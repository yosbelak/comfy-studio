import { Check, Clock, Heart, ImageIcon, Trash2, Wand2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { cn } from '@/lib/cn';
import { fmtDuration } from '@/lib/text';
import { useRuntime, useStudio } from '@/store/studio';
import { denoisePictures } from './DenoisePanel';
import { badgeColor, useEscape } from './hooks';
import { Thumb } from './Thumb';
import type { Inset } from './Canvas';
import { Button, Segmented } from './ui/primitives';

/**
 * Library of every image (laid out like the Comfy Video Studio library): All / Favorites, a card per
 * image with its render time, hover favorite + remove, and Select mode for denoising or removing in bulk.
 * Removing only takes an image off the library: its file stays in ComfyUI's output folder.
 */
export function Gallery({ onOpen, onDenoise, inset }: { onOpen: () => void; onDenoise: () => void; inset?: Inset }) {
  const history = useStudio((s) => s.history);
  const toggleFavorite = useStudio((s) => s.toggleFavorite);
  const removeResults = useStudio((s) => s.removeResults);
  const selectedId = useRuntime((s) => s.selectedId);
  const compareId = useRuntime((s) => s.compareId);
  const set = useRuntime((s) => s.set);
  const addToDenoise = useRuntime((s) => s.addToDenoise);
  const [favOnly, setFavOnly] = useState(false);
  const selecting = useRuntime((s) => s.librarySelect);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const list = useMemo(() => (favOnly ? history.filter((h) => h.favorite) : history), [history, favOnly]);
  const totalMs = useMemo(() => list.reduce((t, h) => t + h.durationMs, 0), [list]);
  const current = selectedId ?? history[0]?.id;
  const done = () => (set({ librarySelect: false }), setSel(new Set()));
  // drop ids removed elsewhere (filmstrip, Clear all)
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

  return (
    // on desktop the grid scrolls under the floating chrome; `inset` keeps its ends clear of it
    <div className="stage-bg min-h-0 flex-1 overflow-y-auto" style={inset && { padding: `${inset.t}px ${inset.r}px ${inset.b}px ${inset.l}px` }}>
      <div className="mx-auto max-w-[1600px] p-4 max-md:p-2">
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
          {list.length > 0 && (
            <span className="flex items-center gap-1.5 font-mono text-[11px] text-ink-400" title="Render time of the images shown, added up">
              <Clock className="size-3.5" /> {fmtDuration(totalMs)} total
            </span>
          )}
          {selecting ? (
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
          )}
        </div>

        {!list.length ? (
          <div className="flex flex-col items-center justify-center gap-2 py-24 text-center text-[13px] text-ink-500">
            <ImageIcon className="size-5" />
            {favOnly ? 'No favorites yet: hover an image and click the heart.' : 'Generated images collect here.'}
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
                      selecting ? toggle(h.id) : e.altKey ? set({ compareId: h.id === compareId ? null : h.id }) : (set({ selectedId: h.id, followLive: false }), onOpen())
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
                      {/* render time, always visible */}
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
        )}
      </div>
    </div>
  );
}
