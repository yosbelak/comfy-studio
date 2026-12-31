import * as RTooltip from '@radix-ui/react-tooltip';
import { ChevronDown, ChevronUp, Columns2, Heart, ImagePlus, ScanText, Trash2, Undo2, Wand2 } from 'lucide-react';
import { type MouseEvent as RMouseEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { activeH3RefMods } from '@/lib/pipelines';
import { fmtDuration } from '@/lib/text';
import { interrogate } from '@/services/interrogate';
import { addImageAsH3Reference } from './H3References';
import { Thumb } from './Thumb';
import { denoisePictures, selectHistoryResult, useRuntime, useStudio } from '@/store/studio';
import type { GenerationResult } from '@/types/comfy';
import { badgeColor } from './hooks';
import { IconButton } from './ui/primitives';

/** "models/KREA2\\foo_v10.safetensors" -> "foo_v10" */
const fileLabel = (path: string) => path.split(/[\\/]/).pop()!.replace(/\.(safetensors|ckpt|pt|pth|gguf|bin)$/i, '');

function when(ms: number) {
  const d = new Date(ms);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`;
}

/** Hover card for a filmstrip thumbnail: what made this image, at a glance. */
function GenInfo({ result }: { result: GenerationResult }) {
  const { request: r, badge } = result;
  const s = r.sampling;
  const upscale = badge === 'UPSCALE' || badge === 'KANDINSKY-SR';
  // library entries from the removed MOSS / Standard engines have neither, so they show no model
  const model = r.profile === 'krea2' ? r.krea2.unet : r.profile === 'h3' ? r.h3?.unet : undefined;
  const speedLora = r.profile === 'krea2' && r.krea2.variant === 'turbo' && r.krea2.turboLora ? { name: r.krea2.turboLora, w: r.krea2.turboLoraStrength } : null;
  const loras = [
    ...(speedLora ? [speedLora] : []),
    ...(r.loras ?? []).filter((l) => l.enabled && l.name).map((l) => ({ name: l.name, w: l.strengthModel })),
    ...(r.refineLoras ?? []).filter((l) => l.enabled && l.name).map((l) => ({ name: l.name, w: l.strengthModel })),
  ];
  const upscaleSide = result.apiPrompt?.resize?.inputs?.['resize_type.shorter_size'];
  const upscaleColor = result.apiPrompt?.post?.inputs?.color_correction_method;
  const kandinskyScale = result.apiPrompt?.sr_upscale?.inputs?.scale;
  const kandinskyCreat = result.apiPrompt?.sr_upscale?.inputs?.creativity;
  const kandinskyDown = result.apiPrompt?.sr_down?.inputs?.megapixels;
  const srSummary =
    r.profile === 'h3' && r.h3?.kandinskySr
      ? `Kandinsky ${r.h3.srScale ?? '2x'} · c=${r.h3.srCreativity ?? 6}${(r.h3.downsizeEnabled ?? true) ? ` → ${r.h3.downsizeMp ?? 4} MP` : ''}`
      : r.kandinsky
        ? 'Kandinsky 2x'
        : null;
  const refMods = r.profile === 'h3' ? activeH3RefMods(r.h3?.refMods) : [];
  const rows: [string, ReactNode][] = upscale
    ? [
        [
          'Model',
          badge === 'KANDINSKY-SR'
            ? `Kandinsky SR 2.0 · ${kandinskyScale ?? '4x'} · c=${kandinskyCreat ?? 6}${kandinskyDown ? ` → ${kandinskyDown} MP` : ''}`
            : `SeedVR2 · short side ${upscaleSide ?? 2160}${upscaleColor ? ` · ${upscaleColor}` : ''}`,
        ],
      ]
    : [
        ['Model', fileLabel(model || '—')],
        ['Size', `${s.width}×${s.height}${result.images.length > 1 ? ` · ${result.images.length} images` : ''}`],
        ['Seed', s.seed],
        ['Sampling', `${s.steps} steps · cfg ${s.cfg} · ${s.sampler}/${s.scheduler}`],
        ...(srSummary ? [['SR', srSummary] as [string, ReactNode]] : []),
        ...(refMods.length
          ? [
              [
                'RefMods',
                refMods.map((m) => (
                  <div key={m.id} className="truncate">
                    {m.name.split('/').pop()} <span className="text-ink-500">×{m.strength.toFixed(2)}{m.copies > 1 ? ` (${m.copies}c)` : ''}</span>
                  </div>
                )),
              ] as [string, ReactNode],
            ]
          : []),
        ...(loras.length ? [['LoRAs', loras.map((l, idx) => <div key={`${l.name}-${idx}`} className="truncate">{fileLabel(l.name)} <span className="text-ink-500">×{l.w}</span></div>)] as [string, ReactNode]] : []),
      ];
  return (
    <div className="space-y-2 text-[11.5px] text-ink-200">
      <div className="flex items-center gap-2 font-mono text-[10.5px]">
        <span className="font-semibold" style={{ color: badgeColor(badge) }}>[{badge}]</span>
        <span className="text-ink-400">{(result.durationMs / 1000).toFixed(1)} s</span>
        <span className="ml-auto text-ink-500">{when(result.createdAt)}</span>
      </div>
      {(r.positive || r.img2img?.caption) && <p className="line-clamp-4 leading-snug text-ink-100">{upscale ? <span className="text-ink-500">Source: </span> : null}{r.positive || r.img2img?.caption}</p>}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 font-mono text-[10.5px]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-ink-500">{k}</dt>
            <dd className="min-w-0 truncate text-ink-200">{v}</dd>
          </div>
        ))}
      </dl>
      {/* where the render time went, in run order (steps under 0.1 s are settings, not work) */}
      {result.timings && result.timings.some((t) => t.ms >= 100) && (
        <div className="border-t border-ink-800 pt-2">
          <div className="mb-1 font-mono text-[10.5px] text-ink-500">Time per step</div>
          <ul className="space-y-0.5 font-mono text-[10.5px]">
            {result.timings
              .filter((t) => t.ms >= 100)
              .map((t, i) => (
                <li key={i} className="flex gap-2">
                  <span className="min-w-0 flex-1 truncate font-sans text-[11px] text-ink-300">{t.label}</span>
                  <span className="shrink-0 text-ink-200">{fmtDuration(t.ms)}</span>
                </li>
              ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** History thumbnails: a row under the canvas (phones), or a floating column at the stage's right edge (desktop). */
export function Filmstrip({
  layout = 'row',
  onDenoise,
  onInterrogate,
}: {
  layout?: 'row' | 'column';
  onDenoise?: () => void;
  onInterrogate?: () => void;
}) {
  const column = layout === 'column';
  const history = useStudio((s) => s.history);
  const profile = useStudio((s) => s.profile);
  const remove = useStudio((s) => s.removeResult);
  const clear = useStudio((s) => s.clearHistory);
  const toggleFavorite = useStudio((s) => s.toggleFavorite);
  const restore = useStudio((s) => s.restoreFromResult);
  const selectedId = useRuntime((s) => s.selectedId);
  const compareId = useRuntime((s) => s.compareId);
  const set = useRuntime((s) => s.set);
  const notify = useRuntime((s) => s.notify);
  const [open, setOpen] = useState(true);
  const [menu, setMenu] = useState<{ result: GenerationResult; x: number; y: number } | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  const current = selectedId ?? history[0]?.id;

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', close, true);
    };
  }, [menu]);

  const openContextMenu = (e: RMouseEvent, result: GenerationResult) => {
    e.preventDefault();
    const x = Math.min(e.clientX, window.innerWidth - 220);
    const y = Math.min(e.clientY, window.innerHeight - 280);
    setMenu({ result, x: Math.max(8, x), y: Math.max(8, y) });
  };

  // vertical wheel scrolls the strip horizontally
  useEffect(() => {
    const el = strip.current;
    if (!el || column) return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        el.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [open, column]);

  // arrow keys step through history when focus is not in a field or a control that uses arrows itself
  // (sliders, radio groups, tabs, menus), and when that control did not already handle the key
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.defaultPrevented || t.closest('input,textarea,select,[contenteditable],[role=dialog],[role=slider],[role=radiogroup],[role=tablist],[role=menu],[role=listbox]')) return;
      const step = { ArrowLeft: -1, ArrowRight: 1, ...(column ? { ArrowUp: -1, ArrowDown: 1 } : {}) }[e.key];
      if (!step) return;
      e.preventDefault();
      const i = history.findIndex((h) => h.id === current);
      const next = history[i + step];
      if (next) selectHistoryResult(next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [history, current, set, column]);

  const clearAll = () => {
    if (!confirm(`Clear all ${history.length} images from the history? The files stay in ComfyUI's output folder.`)) return;
    clear();
    set({ selectedId: null, compareId: null });
  };

  return (
    <footer className={column ? 'glass pointer-events-auto flex max-h-full w-[92px] flex-col rounded-2xl' : 'shrink-0 border-t border-ink-800 bg-ink-900'}>
      {column ? (
        <div className="flex h-9 shrink-0 items-center justify-between pl-2.5 pr-1">
          <button onClick={() => setOpen((o) => !o)} aria-expanded={open} title={open ? 'Hide history' : 'Show history'} className="flex items-center gap-1 text-[11.5px] font-medium text-ink-300 hover:text-ink-100">
            {open ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
            {history.length}
          </button>
          {history.length > 0 && (
            <IconButton label="Clear all history" onClick={clearAll} className="size-6 hover:text-danger">
              <Trash2 className="size-3" />
            </IconButton>
          )}
        </div>
      ) : (
        <div className="flex h-8 items-center justify-between px-3">
          <button onClick={() => setOpen((o) => !o)} className="flex items-center gap-1.5 text-[12px] font-medium text-ink-400 hover:text-ink-200">
            {open ? <ChevronDown className="size-3.5" /> : <ChevronUp className="size-3.5" />}
            History · {history.length}
          </button>
          <span className="text-[11px] text-ink-500 max-xl:hidden">Click to view · Alt+click to compare · ←/→ to step</span>
          {history.length > 0 && (
            <button
              onClick={clearAll}
              className="flex items-center gap-1 rounded-md border border-ink-700 px-2 py-0.5 text-[11px] font-medium text-ink-300 transition-colors hover:border-danger/60 hover:text-danger focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:px-3 pointer-coarse:py-1.5 pointer-coarse:text-[12px]"
            >
              <Trash2 className="size-3" /> Clear all
            </button>
          )}
        </div>
      )}
      {open && (
        <div ref={strip} className={column ? 'flex min-h-0 flex-col gap-1.5 overflow-y-auto px-1.5 pb-1.5' : 'flex h-[112px] gap-2 overflow-x-auto px-3 pb-3'}>
          {history.length === 0 && <div className={cn('flex flex-1 items-center justify-center text-[12px] text-ink-500', column && 'px-1 py-6 text-center text-[11px]')}>{column ? 'No images yet' : 'Generated images collect here.'}</div>}
          {history.map((h) => (
            <div key={h.id} className={cn('group relative shrink-0', !column && 'h-full')}>
              <RTooltip.Root delayDuration={250}>
              <RTooltip.Trigger asChild>
              <button
                onClick={(e) => (e.altKey ? set({ compareId: h.id === compareId ? null : h.id }) : selectHistoryResult(h))}
                onContextMenu={(e) => openContextMenu(e, h)}
                className={cn(
                  'relative block overflow-hidden border-2 bg-ink-850 transition-colors focus-visible:outline-2 focus-visible:outline-accent',
                  column ? 'w-full rounded-xl' : 'h-full rounded-md',
                  h.id === current ? 'border-accent' : h.id === compareId ? 'border-white/70' : 'border-transparent hover:border-ink-600',
                )}
              >
                <Thumb image={h.images[0]} size={320} alt="" loading="lazy" className={column ? 'aspect-[4/5] w-full object-cover' : 'h-full w-auto max-w-[220px] object-cover'} />
                <span
                  className="absolute left-1 top-1 rounded bg-black/70 px-1 py-px font-mono text-[9.5px] font-semibold opacity-0 transition-opacity group-hover:opacity-100 pointer-coarse:top-auto pointer-coarse:bottom-1 pointer-coarse:opacity-100"
                  style={{ color: badgeColor(h.badge) }}
                >
                  [{h.badge}]
                </span>
                <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1 font-mono text-[9.5px] text-white" title="Render time">
                  {fmtDuration(h.durationMs)}
                  {h.images.length > 1 && ` ×${h.images.length}`}
                </span>
                {h.id === compareId && <span className="absolute bottom-1 left-1 rounded bg-white px-1 font-mono text-[9.5px] font-semibold text-ink-950">B</span>}
              </button>
              </RTooltip.Trigger>
              <RTooltip.Portal>
                <RTooltip.Content side={column ? 'left' : 'top'} align="start" sideOffset={8} collisionPadding={8} className="z-50 w-80 rounded-lg border border-ink-700 bg-ink-900/95 p-3 shadow-2xl backdrop-blur pointer-coarse:hidden">
                  <GenInfo result={h} />
                </RTooltip.Content>
              </RTooltip.Portal>
              </RTooltip.Root>
              <IconButton
                label="Remove from session"
                className="absolute right-1 top-1 size-6 bg-black/60 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                onClick={() => remove(h.id)}
              >
                <Trash2 className="size-3" />
              </IconButton>
            </div>
          ))}
        </div>
      )}
      {menu && (
        <div
          role="menu"
          onPointerDown={(e) => e.stopPropagation()}
          style={{ left: menu.x, top: menu.y }}
          className="glass fixed z-50 w-52 space-y-0.5 rounded-xl border border-white/15 bg-ink-900/95 p-1.5 shadow-2xl"
        >
          <div className="flex items-center justify-between px-2.5 py-1 font-mono text-[10px] text-ink-400">
            <span style={{ color: badgeColor(menu.result.badge) }}>{menu.result.badge}</span>
            <span>{fmtDuration(menu.result.durationMs)}</span>
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              set({ compareId: menu.result.id === compareId ? null : menu.result.id });
              setMenu(null);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-200 hover:bg-white/[0.08]"
          >
            <Columns2 className="size-3.5 text-ink-400" /> {menu.result.id === compareId ? 'Clear compare B' : 'Pin as Compare B'}
          </button>
          {profile === 'h3' && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                addImageAsH3Reference(menu.result.images[0]);
                setMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-200 hover:bg-white/[0.08]"
            >
              <ImagePlus className="size-3.5 text-h3" /> Add as H3 Ref
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              useRuntime.getState().addToDenoise(denoisePictures([menu.result]), { replace: true, manual: false });
              onDenoise?.();
              setMenu(null);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-200 hover:bg-white/[0.08]"
          >
            <Wand2 className="size-3.5 text-k2" /> Denoise with Krea 2
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onInterrogate?.();
              void interrogate(menu.result.images[0]);
              setMenu(null);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-200 hover:bg-white/[0.08]"
          >
            <ScanText className="size-3.5 text-ink-400" /> Interrogate image
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              restore(menu.result);
              notify('info', 'Settings restored from this image');
              setMenu(null);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-200 hover:bg-white/[0.08]"
          >
            <Undo2 className="size-3.5 text-ink-400" /> Reuse all settings
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              toggleFavorite(menu.result.id);
              setMenu(null);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-200 hover:bg-white/[0.08]"
          >
            <Heart className={cn('size-3.5', menu.result.favorite ? 'fill-current text-rose-400' : 'text-ink-400')} />{' '}
            {menu.result.favorite ? 'Remove favorite' : 'Favorite'}
          </button>
          <div className="my-1 border-t border-white/[0.06]" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              remove(menu.result.id);
              setMenu(null);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-danger hover:bg-danger/10"
          >
            <Trash2 className="size-3.5" /> Remove from session
          </button>
        </div>
      )}
    </footer>
  );
}
