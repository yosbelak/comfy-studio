import { Check, Clock, FolderSearch, HardDrive, Heart, ImageIcon, ImagePlus, RefreshCw, Search, Trash2, Wand2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { newId } from '@/lib/browser';
import { cn } from '@/lib/cn';
import { activeH3RefMods } from '@/lib/pipelines';
import { fmtDuration } from '@/lib/text';
import { comfy } from '@/services/comfyClient';
import { denoisePictures, selectHistoryResult, useRuntime, useStudio } from '@/store/studio';
import type { GenerationResult, ImageRef, ProfileId } from '@/types/comfy';
import type { Inset } from './Canvas';
import { addImageAsH3Reference } from './H3References';
import { badgeColor, useEscape } from './hooks';
import { Thumb } from './Thumb';
import { Button, IconButton, Segmented } from './ui/primitives';

type EngineFilter = 'all' | 'krea2' | 'h3' | 'refmod' | 'sr';

interface DiskOutputItem {
  filename: string;
  subfolder: string;
  type: 'output';
  mtime: number;
  size: number;
  width: number;
  height: number;
  badge: string;
  profile: ProfileId;
  prompt: string;
  refMods: string[];
}

function itemMatchesEngine(h: GenerationResult, filter: EngineFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'krea2') return h.profile === 'krea2' || h.badge.startsWith('K2');
  if (filter === 'h3') return h.profile === 'h3' || h.badge.startsWith('H3');
  if (filter === 'refmod') return /^H3-(?:REF-)?MOD/.test(h.badge) || activeH3RefMods(h.request.h3?.refMods).length > 0;
  if (filter === 'sr') return h.badge.includes('SR') || h.badge === 'UPSCALE' || Boolean(h.request.h3?.kandinskySr);
  return true;
}

function resultRefModNames(h: GenerationResult): string[] {
  return activeH3RefMods(h.request.h3?.refMods).map((m) => m.label?.trim() || m.name.split('/').pop() || m.name);
}

/**
 * Library of generated images:
 * - Session tab: search by prompt/model/RefMod, filter by Favorites / Engine / RefMod character, Select mode for bulk Denoise or Remove.
 * - Server Disk tab (/studio/outputs): browse every output file saved on ComfyUI's disk across devices (HOME-PC, TOKO-PC, tablet),
 *   open directly onto Canvas, send to Denoise, or attach as an H3 reference.
 */
export function Gallery({ onOpen, onDenoise, inset }: { onOpen: () => void; onDenoise: () => void; inset?: Inset }) {
  const history = useStudio((s) => s.history);
  const profile = useStudio((s) => s.profile);
  const addResult = useStudio((s) => s.addResult);
  const toggleFavorite = useStudio((s) => s.toggleFavorite);
  const removeResults = useStudio((s) => s.removeResults);
  const selectedId = useRuntime((s) => s.selectedId);
  const compareId = useRuntime((s) => s.compareId);
  const set = useRuntime((s) => s.set);
  const addToDenoise = useRuntime((s) => s.addToDenoise);

  const [source, setSource] = useState<'session' | 'disk'>('session');
  const [favOnly, setFavOnly] = useState(false);
  const [engineFilter, setEngineFilter] = useState<EngineFilter>('all');
  const [refModFilter, setRefModFilter] = useState('');
  const [query, setQuery] = useState('');
  const selecting = useRuntime((s) => s.librarySelect);
  const [sel, setSel] = useState<Set<string>>(new Set());

  // Server disk browser state
  const [diskPrefix, setDiskPrefix] = useState<'studio' | 'all'>('studio');
  const [diskItems, setDiskItems] = useState<DiskOutputItem[]>([]);
  const [diskTotal, setDiskTotal] = useState(0);
  const [diskHasMore, setDiskHasMore] = useState(false);
  const [diskLoading, setDiskLoading] = useState(false);
  const [diskError, setDiskError] = useState('');

  const availableRefMods = useMemo(() => {
    const names = new Set<string>();
    for (const h of history) {
      for (const n of resultRefModNames(h)) names.add(n);
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [history]);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return history.filter((h) => {
      if (favOnly && !h.favorite) return false;
      if (!itemMatchesEngine(h, engineFilter)) return false;
      const mods = resultRefModNames(h);
      if (refModFilter && !mods.includes(refModFilter)) return false;
      if (q) {
        const hay = `${h.request.positive} ${h.request.img2img?.caption ?? ''} ${h.badge} ${mods.join(' ')} ${h.images[0]?.filename ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [history, favOnly, engineFilter, refModFilter, query]);

  const totalMs = useMemo(() => list.reduce((t, h) => t + h.durationMs, 0), [list]);
  const current = selectedId ?? history[0]?.id;
  const done = () => (set({ librarySelect: false }), setSel(new Set()));

  // Drop ids removed elsewhere (filmstrip, Clear all)
  useEffect(() => setSel((s) => new Set([...s].filter((id) => history.some((h) => h.id === id)))), [history]);
  useEscape(selecting, done);

  const toggle = (id: string) => setSel((s) => (s.has(id) ? (s.delete(id), new Set(s)) : new Set(s.add(id))));

  const remove = (ids: string[]) => {
    if (!confirm(`Remove ${ids.length} image${ids.length === 1 ? '' : 's'} from the library? The files stay in ComfyUI's output folder.`)) return false;
    removeResults(ids);
    if (ids.includes(selectedId ?? '')) set({ selectedId: null });
    if (ids.includes(compareId ?? '')) set({ compareId: null });
    return true;
  };

  const denoise = () => {
    addToDenoise(denoisePictures(history.filter((h) => sel.has(h.id))), { replace: true, manual: true });
    done();
    onDenoise();
  };

  const fetchDiskOutputs = useCallback(
    async (offset = 0, append = false) => {
      setDiskLoading(true);
      setDiskError('');
      try {
        const params = new URLSearchParams({
          prefix: diskPrefix,
          offset: String(offset),
          limit: '60',
        });
        if (query.trim()) params.set('q', query.trim());
        const res = await fetch(comfy.url(`/studio/outputs?${params}`));
        if (res.status === 404) {
          throw new Error('Restart ComfyUI once to enable /studio/outputs cross-device disk browsing.');
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as { items?: DiskOutputItem[]; total?: number; hasMore?: boolean };
        const incoming = data.items ?? [];
        setDiskItems((prev) => (append ? [...prev, ...incoming] : incoming));
        setDiskTotal(data.total ?? incoming.length);
        setDiskHasMore(Boolean(data.hasMore));
      } catch (e) {
        setDiskError((e as Error).message);
      } finally {
        setDiskLoading(false);
      }
    },
    [diskPrefix, query],
  );

  useEffect(() => {
    if (source !== 'disk') return;
    const t = setTimeout(() => void fetchDiskOutputs(0, false), query.trim() ? 220 : 0);
    return () => clearTimeout(t);
  }, [source, fetchDiskOutputs, query]);

  const openDiskItemOnCanvas = (item: DiskOutputItem) => {
    const imgRef: ImageRef = { filename: item.filename, subfolder: item.subfolder, type: 'output' };
    const existing = history.find((h) => h.images.some((im) => im.filename === imgRef.filename && im.subfolder === imgRef.subfolder && im.type === 'output'));
    if (existing) {
      selectHistoryResult(existing);
      onOpen();
      return;
    }
    const baseReq = useStudio.getState().buildRequest();
    const synth: GenerationResult = {
      id: newId(),
      promptId: `disk-${item.mtime}`,
      images: [imgRef],
      profile: item.profile || 'h3',
      badge: item.badge || 'OUTPUT',
      createdAt: item.mtime || Date.now(),
      durationMs: 0,
      request: {
        ...baseReq,
        profile: item.profile || baseReq.profile,
        positive: item.prompt || '',
        sampling: {
          ...baseReq.sampling,
          width: item.width || baseReq.sampling.width,
          height: item.height || baseReq.sampling.height,
        },
      },
    };
    addResult(synth);
    selectHistoryResult(synth);
    onOpen();
  };

  return (
    // on desktop the grid scrolls under the floating chrome; `inset` keeps its ends clear of it
    <div className="stage-bg min-h-0 flex-1 overflow-y-auto" style={inset && { padding: `${inset.t}px ${inset.r}px ${inset.b}px ${inset.l}px` }}>
      <div className="mx-auto max-w-[1600px] p-4 max-md:p-2">
        {/* Top Row: Source + Search + Select / Refresh */}
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Segmented<'session' | 'disk'>
            size="sm"
            value={source}
            onChange={(v) => {
              setSource(v);
              if (v === 'disk' && selecting) done();
            }}
            options={[
              { value: 'session', label: `Session (${history.length})` },
              { value: 'disk', label: diskTotal > 0 ? `Server Disk (${diskTotal})` : 'Server Disk' },
            ]}
          />

          <div className="relative min-w-[200px] flex-1 max-w-sm">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-500" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={source === 'disk' ? 'Search prompt, filename, badge…' : 'Search prompts, RefMods, badges…'}
              aria-label="Search library"
              className="h-8 w-full rounded-lg border border-ink-700 bg-ink-900/90 pl-8 pr-7 text-[12px] text-ink-100 outline-none placeholder:text-ink-500 focus:border-ink-500"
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

          {source === 'session' ? (
            selecting ? (
              <div className="ml-auto flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-[12px] text-ink-400">{sel.size ? `${sel.size} selected` : 'Click images to select them'}</span>
                <Button size="sm" variant="ghost" onClick={() => setSel(new Set(list.map((h) => h.id)))}>
                  All
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setSel(new Set(list.filter((h) => !h.favorite).map((h) => h.id)))}>
                  Non-favorites
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setSel(new Set())}>
                  None
                </Button>
                <Button size="sm" disabled={!sel.size} onClick={denoise}>
                  <Wand2 className="size-3.5" /> Denoise {sel.size || ''}
                </Button>
                <Button size="sm" variant="danger" disabled={!sel.size} onClick={() => remove([...sel]) && done()}>
                  <Trash2 className="size-3.5" /> Remove {sel.size || ''}
                </Button>
                <Button size="sm" onClick={done}>
                  Done
                </Button>
              </div>
            ) : (
              list.length > 0 && (
                <Button size="sm" className="ml-auto" onClick={() => set({ librarySelect: true })}>
                  <Check className="size-3.5" /> Select
                </Button>
              )
            )
          ) : (
            <div className="ml-auto flex items-center gap-1.5">
              <Segmented<'studio' | 'all'>
                size="sm"
                value={diskPrefix}
                onChange={setDiskPrefix}
                options={[
                  { value: 'studio', label: 'Studio folder' },
                  { value: 'all', label: 'All outputs' },
                ]}
              />
              <IconButton label="Refresh disk outputs" onClick={() => void fetchDiskOutputs(0, false)} disabled={diskLoading}>
                <RefreshCw className={cn('size-3.5', diskLoading && 'animate-spin')} />
              </IconButton>
            </div>
          )}
        </div>

        {/* Session Filter Row */}
        {source === 'session' && (
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <Segmented<'all' | 'fav'>
              size="sm"
              value={favOnly ? 'fav' : 'all'}
              onChange={(v) => setFavOnly(v === 'fav')}
              options={[
                { value: 'all', label: `All ${history.length}` },
                { value: 'fav', label: `Favorites ${history.filter((h) => h.favorite).length}` },
              ]}
            />
            <Segmented<EngineFilter>
              size="sm"
              value={engineFilter}
              onChange={setEngineFilter}
              options={[
                { value: 'all', label: 'Any' },
                { value: 'krea2', label: 'K2' },
                { value: 'h3', label: 'H3' },
                { value: 'refmod', label: 'RefMod' },
                { value: 'sr', label: 'SR' },
              ]}
            />
            {availableRefMods.length > 0 && (
              <select
                aria-label="Filter by RefMod character"
                value={refModFilter}
                onChange={(e) => setRefModFilter(e.target.value)}
                className="h-7 rounded-lg border border-ink-700 bg-ink-900 px-2 text-[11.5px] text-ink-200 outline-none focus:border-h3/60"
              >
                <option value="">All characters ({availableRefMods.length})</option>
                {availableRefMods.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            )}
            {(favOnly || engineFilter !== 'all' || refModFilter || query.trim()) && (
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-[11px]"
                onClick={() => {
                  setFavOnly(false);
                  setEngineFilter('all');
                  setRefModFilter('');
                  setQuery('');
                }}
              >
                Reset filters
              </Button>
            )}
            {list.length > 0 && (
              <span className="ml-auto flex items-center gap-1.5 font-mono text-[11px] text-ink-400" title="Render time of the images shown, added up">
                <Clock className="size-3.5" /> {list.length} shown · {fmtDuration(totalMs)} total
              </span>
            )}
          </div>
        )}

        {source === 'session' ? (
          !list.length ? (
            <div className="flex flex-col items-center justify-center gap-2 py-24 text-center text-[13px] text-ink-500">
              <ImageIcon className="size-5" />
              {history.length > 0
                ? 'No images match the current filter.'
                : favOnly
                  ? 'No favorites yet: hover an image and click the heart.'
                  : 'Generated images collect here.'}
            </div>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3 max-sm:grid-cols-[repeat(2,minmax(0,1fr))] max-sm:gap-2">
              {list.map((h) => {
                const on = sel.has(h.id);
                const { width, height } = h.request.sampling;
                return (
                  <div key={h.id} className="group relative">
                    <button
                      onClick={(e) =>
                        selecting ? toggle(h.id) : e.altKey ? set({ compareId: h.id === compareId ? null : h.id }) : (selectHistoryResult(h), onOpen())
                      }
                      aria-pressed={selecting ? on : undefined}
                      title={(h.request.positive || h.request.img2img?.caption || '').slice(0, 200)}
                      className={cn(
                        'w-full overflow-hidden rounded-xl border bg-ink-900 text-left focus-visible:outline-2 focus-visible:outline-accent',
                        on ? 'border-accent ring-2 ring-accent/40' : h.id === current ? 'border-ink-400' : h.id === compareId ? 'border-ink-500' : 'border-ink-800 hover:border-ink-600',
                      )}
                    >
                      <div className="relative aspect-[4/5] bg-black">
                        <Thumb image={h.images[0]} size={640} alt="" loading="lazy" className={cn('size-full object-contain', on && 'opacity-60')} />
                        {h.favorite && <Heart className="absolute right-2 top-2 size-4 fill-ink-100 text-ink-100 group-hover:opacity-0" />}
                        <span className="absolute bottom-2 right-2 flex items-center gap-1 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10.5px] text-white">
                          <Clock className="size-3" />
                          {fmtDuration(h.durationMs)}
                          {h.images.length > 1 && ` · ×${h.images.length}`}
                        </span>
                        {h.id === compareId && <span className="absolute bottom-2 left-2 rounded bg-white px-1 font-mono text-[10px] font-semibold text-ink-950">B</span>}
                        {selecting && (
                          <span className={cn('absolute left-2 top-2 flex size-5 items-center justify-center rounded-md border', on ? 'border-accent bg-accent text-ink-950' : 'border-white/60 bg-black/50')}>
                            {on && <Check className="size-3.5" />}
                          </span>
                        )}
                      </div>
                      <div className="p-2.5">
                        <div className="truncate text-[12.5px] font-medium text-ink-100">{h.request.positive.trim() || h.request.img2img?.caption || 'Untitled'}</div>
                        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 whitespace-nowrap font-mono text-[10.5px] text-ink-500">
                          <span className="font-semibold" style={{ color: badgeColor(h.badge) }}>
                            {h.badge}
                          </span>
                          <span className="truncate">
                            · {width}×{height} · {new Date(h.createdAt).toLocaleDateString([], { day: 'numeric', month: 'short' })}
                          </span>
                        </div>
                      </div>
                    </button>
                    {!selecting && (
                      <div className="absolute right-2 top-2 flex gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
                        <button
                          aria-label={h.favorite ? 'Remove from favorites' : 'Add to favorites'}
                          title={h.favorite ? 'Unfavorite' : 'Favorite'}
                          onClick={() => toggleFavorite(h.id)}
                          className="rounded-md bg-black/75 p-1.5 text-white/80 hover:text-white"
                        >
                          <Heart className={cn('size-3.5', h.favorite && 'fill-current text-white')} />
                        </button>
                        <button aria-label="Remove from the library" title="Remove" onClick={() => remove([h.id])} className="rounded-md bg-black/75 p-1.5 text-white/80 hover:text-danger">
                          <Trash2 className="size-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )
        ) : (
          <div className="space-y-4">
            {diskError ? (
              <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-amber-400/35 bg-amber-400/10 px-6 py-10 text-center text-[12.5px] text-amber-200">
                <HardDrive className="size-5 text-amber-400" />
                <p>{diskError}</p>
              </div>
            ) : diskItems.length === 0 && !diskLoading ? (
              <div className="flex flex-col items-center justify-center gap-2 py-24 text-center text-[13px] text-ink-500">
                <FolderSearch className="size-5" />
                {query.trim() ? 'No saved output files match that search.' : 'No output images found on disk in this folder.'}
              </div>
            ) : (
              <>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3 max-sm:grid-cols-[repeat(2,minmax(0,1fr))] max-sm:gap-2">
                  {diskItems.map((item) => {
                    const imgRef: ImageRef = { filename: item.filename, subfolder: item.subfolder, type: 'output' };
                    return (
                      <div key={`${item.subfolder}/${item.filename}`} className="group relative">
                        <button
                          type="button"
                          onClick={() => openDiskItemOnCanvas(item)}
                          title={item.prompt || `${item.subfolder ? `${item.subfolder}/` : ''}${item.filename}`}
                          className="w-full overflow-hidden rounded-xl border border-ink-800 bg-ink-900 text-left transition-colors hover:border-ink-500 focus-visible:outline-2 focus-visible:outline-accent"
                        >
                          <div className="relative aspect-[4/5] bg-black">
                            <Thumb image={imgRef} size={640} alt={item.filename} loading="lazy" className="size-full object-contain" />
                            {item.refMods.length > 0 && (
                              <span className="absolute left-2 top-2 max-w-[75%] truncate rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-h3">
                                {item.refMods.join(', ')}
                              </span>
                            )}
                          </div>
                          <div className="p-2.5">
                            <div className="truncate text-[12.5px] font-medium text-ink-100">{item.prompt || item.filename}</div>
                            <div className="mt-0.5 flex min-w-0 items-center gap-1.5 whitespace-nowrap font-mono text-[10.5px] text-ink-500">
                              <span className="font-semibold" style={{ color: badgeColor(item.badge) }}>
                                {item.badge}
                              </span>
                              <span className="truncate">
                                {item.width && item.height ? `· ${item.width}×${item.height} ` : ''}
                                · {new Date(item.mtime).toLocaleDateString([], { day: 'numeric', month: 'short' })}
                              </span>
                            </div>
                          </div>
                        </button>
                        <div className="absolute right-2 top-2 flex gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
                          {profile === 'h3' && (
                            <button
                              type="button"
                              aria-label="Add as H3 Ref"
                              title="Add as H3 reference (<Picture N>)"
                              onClick={() => addImageAsH3Reference(imgRef)}
                              className="rounded-md bg-black/80 p-1.5 text-h3 hover:bg-black"
                            >
                              <ImagePlus className="size-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            aria-label="Send to Denoise"
                            title="Denoise with Krea 2"
                            onClick={() => {
                              addToDenoise([{ image: imgRef, prompt: '' }], { replace: true, manual: false });
                              onDenoise();
                            }}
                            className="rounded-md bg-black/80 p-1.5 text-k2 hover:bg-black"
                          >
                            <Wand2 className="size-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
                {diskHasMore && (
                  <div className="flex justify-center pt-2">
                    <Button size="sm" variant="outline" disabled={diskLoading} onClick={() => void fetchDiskOutputs(diskItems.length, true)}>
                      {diskLoading ? 'Loading…' : `Load more (${diskItems.length} of ${diskTotal})`}
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
