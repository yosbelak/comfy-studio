import * as Popover from '@radix-ui/react-popover';
import { ArrowUpRight, Braces, Check, ChevronDown, Columns2, Download, Ellipsis, ImagePlus, Maximize, ScanSearch, Undo2, Wand2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { cn } from '@/lib/cn';
import { buildPrompt, type ColorCorrection } from '@/lib/pipelines';
import { fmtDuration, SIZE_STEP } from '@/lib/text';
import { comfy } from '@/services/comfyClient';
import { upscale, useUpscale, type UpscaleEngine } from '@/services/generation';
import { useRuntime, useStudio, type JobState } from '@/store/studio';
import type { GenerationResult } from '@/types/comfy';
import { badgeColor } from './hooks';
import { Button, FieldLabel, IconButton, Segmented, SliderField, Toggle } from './ui/primitives';
import { copyText } from '@/lib/browser';
import { denoisePictures } from './DenoisePanel';
import { addImageAsH3Reference } from './H3References';
import { Thumb } from './Thumb';

/** Space the floating chrome takes on each side of the stage, in px (all 0 on phones). */
export type Inset = { t: number; r: number; b: number; l: number };
const NO_INSET: Inset = { t: 0, r: 0, b: 0, l: 0 };

/** What the canvas shows: the picked image (or the newest), the live preview, the A/B partner. */
function useShown() {
  const history = useStudio((s) => s.history);
  const selectedId = useRuntime((s) => s.selectedId);
  const compareId = useRuntime((s) => s.compareId);
  const previewUrl = useRuntime((s) => s.previewUrl);
  const followLive = useRuntime((s) => s.followLive);
  const jobs = useRuntime((s) => s.jobs);
  const active = Object.values(jobs).find((j) => j.status === 'running') ?? Object.values(jobs).find((j) => j.status === 'queued');
  const selected = history.find((h) => h.id === selectedId) ?? history[0];
  const compare = compareId ? history.find((h) => h.id === compareId) : undefined;
  return { active, selected, compare, previewUrl, showPreview: !!previewUrl && active?.status === 'running' && followLive };
}

/** The image's action pill (download, upscale, denoise ...), placed by the shell on desktop. */
export function ImageActions({ onDenoise }: { onDenoise: () => void }) {
  const { selected, compare, showPreview } = useShown();
  return selected && !showPreview ? <ExportDock result={selected} compare={compare} onDenoise={onDenoise} /> : null;
}

/**
 * Full-bleed stage: the image centred in the space the floating chrome leaves (`inset`), over a blurred,
 * dimmed copy of itself. `actions` draws the image's action pill here (phones); desktop places it itself.
 */
export function Canvas({ inset = NO_INSET, actions = true, onDenoise }: { inset?: Inset; actions?: boolean; onDenoise: () => void }) {
  const { active, selected, compare, previewUrl, showPreview } = useShown();
  return (
    <main className="stage-bg relative flex min-w-0 flex-1 flex-col overflow-hidden">
      {selected && (
        <Thumb key={`bg-${selected.id}`} image={selected.images[0]} size={320} alt="" aria-hidden className="pointer-events-none absolute inset-0 size-full scale-125 object-cover opacity-30 blur-3xl saturate-150" />
      )}
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_20%,rgb(10_10_10/0.8)_100%)]" />
      <Viewport
        key={selected?.id ?? 'empty'}
        src={showPreview ? previewUrl! : selected ? comfy.viewUrl(selected.images[0]) : undefined}
        compareSrc={!showPreview && compare && compare.id !== selected?.id ? comfy.viewUrl(compare.images[0]) : undefined}
        live={showPreview}
        inset={inset}
      />
      {active && <StatusOverlay job={active} inset={inset} />}
      {actions && selected && !showPreview && (
        <div className="absolute inset-x-3 bottom-3 flex justify-center">
          <ExportDock result={selected} compare={compare} onDenoise={onDenoise} />
        </div>
      )}
    </main>
  );
}

// ----------------------------------------------------------------- viewport

function Viewport({ src, compareSrc, live, inset }: { src?: string; compareSrc?: string; live?: boolean; inset: Inset }) {
  const box = useRef<HTMLDivElement | null>(null);
  /** the area the image fits into: the stage minus the floating chrome */
  const stage = useRef<HTMLDivElement | null>(null);
  const [nat, setNat] = useState<{ w: number; h: number } | null>(null);
  const [view, setView] = useState<{ z: number; x: number; y: number } | null>(null);
  const [split, setSplit] = useState(0.5);
  const drag = useRef<{ mode: 'pan' | 'split'; sx: number; sy: number; vx: number; vy: number } | null>(null);

  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  // callback ref: observe the element whenever it mounts (an effect could run before it exists)
  const ro = useRef<ResizeObserver | null>(null);
  const setStage = useCallback((el: HTMLDivElement | null) => {
    stage.current = el;
    ro.current?.disconnect();
    if (!el) return;
    ro.current = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.current.observe(el);
  }, []);
  const pad = size.w < 500 ? 16 : 32;
  const fit = useMemo(() => (nat && size.w ? Math.min((size.w - pad) / nat.w, (size.h - pad) / nat.h, 1) : 1), [nat, size, pad]);
  // touch: live pointers for pinch, plus the last tap for double-tap
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dist: number; z: number; mx: number; my: number; x: number; y: number } | null>(null);
  const lastTap = useRef({ t: 0, x: 0, y: 0 });

  const z = view?.z ?? fit;
  const tx = view?.x ?? 0;
  const ty = view?.y ?? 0;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!nat) return;
      e.preventDefault();
      const r = stage.current!.getBoundingClientRect();
      const mx = e.clientX - r.left - r.width / 2;
      const my = e.clientY - r.top - r.height / 2;
      setView((v) => {
        const cz = v?.z ?? fit;
        const nz = Math.min(8, Math.max(0.05, cz * Math.exp(-e.deltaY * 0.0015)));
        const k = nz / cz;
        const cx = v?.x ?? 0;
        const cy = v?.y ?? 0;
        return { z: nz, x: mx - (mx - cx) * k, y: my - (my - cy) * k };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [nat, fit]);

  /** two-finger state relative to the viewport centre (the image is centred there) */
  const twoFinger = () => {
    const [a, b] = [...pointers.current.values()];
    const r = stage.current!.getBoundingClientRect();
    return { dist: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2 - r.left - r.width / 2, my: (a.y + b.y) / 2 - r.top - r.height / 2 };
  };

  const onDown = (e: RPointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    if (pointers.current.size === 2) {
      drag.current = null;
      pinch.current = { ...twoFinger(), z, x: tx, y: ty };
      return;
    }
    const isSplit = (e.target as HTMLElement).dataset.split === '1';
    drag.current = { mode: isSplit ? 'split' : 'pan', sx: e.clientX, sy: e.clientY, vx: tx, vy: ty };
  };
  const onUp = (e: RPointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pinch.current) {
      if (pointers.current.size < 2) pinch.current = null;
      return;
    }
    const d = drag.current;
    drag.current = null;
    // double-tap / double-click toggles fit <-> 1:1 (ignored after a real drag)
    if (d && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 10) {
      const now = Date.now();
      const near = Math.hypot(e.clientX - lastTap.current.x, e.clientY - lastTap.current.y) < 30;
      if (now - lastTap.current.t < 320 && near) {
        setView((v) => (v ? null : { z: 1, x: 0, y: 0 }));
        lastTap.current.t = 0;
      } else lastTap.current = { t: now, x: e.clientX, y: e.clientY };
    }
  };
  const onMove = (e: RPointerEvent) => {
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const p = pinch.current;
    if (p && pointers.current.size === 2) {
      const now = twoFinger();
      const nz = Math.min(8, Math.max(0.05, p.z * (now.dist / p.dist)));
      const k = nz / p.z;
      // keep the image point under the starting midpoint under the current midpoint
      setView({ z: nz, x: now.mx - (p.mx - p.x) * k, y: now.my - (p.my - p.y) * k });
      return;
    }
    const d = drag.current;
    if (!d || !nat) return;
    if (d.mode === 'pan') setView({ z, x: d.vx + e.clientX - d.sx, y: d.vy + e.clientY - d.sy });
    else {
      const img = box.current!.querySelector('[data-img="a"]')!.getBoundingClientRect();
      setSplit(Math.min(1, Math.max(0, (e.clientX - img.left) / img.width)));
    }
  };

  if (!src) return <EmptyState inset={inset} />;

  const w = (nat?.w ?? 0) * z;
  const h = (nat?.h ?? 0) * z;
  const style = { width: w, height: h, transform: `translate(${tx}px, ${ty}px)` };

  return (
    <div
      ref={box}
      className={cn('relative min-h-0 flex-1 touch-none overflow-hidden', drag.current?.mode === 'pan' ? 'cursor-grabbing' : 'cursor-grab')}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      <div ref={setStage} className="absolute flex items-center justify-center" style={{ top: inset.t, right: inset.r, bottom: inset.b, left: inset.l }}>
        <div className="relative shrink-0 shadow-[0_30px_100px_-20px_rgba(0,0,0,0.95)] ring-1 ring-white/10" style={style} data-img="a">
          <img
            src={src}
            alt="Generated output"
            draggable={false}
            onLoad={(e) => {
              const t = e.currentTarget;
              if (!nat || nat.w !== t.naturalWidth || nat.h !== t.naturalHeight) setNat({ w: t.naturalWidth, h: t.naturalHeight });
            }}
            className={cn('block size-full select-none', z > 1.5 && '[image-rendering:pixelated]', live && 'opacity-90')}
          />
          {compareSrc && (
            <>
              <img src={compareSrc} alt="Comparison" draggable={false} className="absolute inset-0 block size-full select-none object-fill" style={{ clipPath: `inset(0 0 0 ${split * 100}%)` }} />
              <div data-split="1" className="absolute inset-y-0 z-10 -ml-3 w-6 cursor-ew-resize" style={{ left: `${split * 100}%` }}>
                <div data-split="1" className="mx-auto h-full w-0.5 bg-white/90 shadow" />
                <div data-split="1" className="absolute left-1/2 top-1/2 flex size-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white text-ink-950 shadow-lg">
                  <Columns2 data-split="1" className="size-3.5" />
                </div>
              </div>
              <span className="absolute left-2 top-2 rounded bg-black/60 px-1.5 py-0.5 font-mono text-[10.5px]">A</span>
              <span className="absolute right-2 top-2 rounded bg-black/60 px-1.5 py-0.5 font-mono text-[10.5px]">B</span>
            </>
          )}
        </div>
      </div>
      <div className="glass absolute flex items-center gap-1 rounded-xl p-1 opacity-55 transition-opacity hover:opacity-100 max-md:hidden" style={{ right: inset.r + 4, top: inset.t + 4 }}>
        <IconButton label="Fit (double-click toggles 1:1)" onClick={() => setView(null)}>
          <Maximize className="size-3.5" />
        </IconButton>
        <IconButton label="Actual pixels" onClick={() => setView({ z: 1, x: 0, y: 0 })}>
          <ScanSearch className="size-3.5" />
        </IconButton>
        <span className="w-12 text-center font-mono text-[11px] text-ink-300">{Math.round(z * 100)}%</span>
        {nat && <span className="pr-1.5 font-mono text-[11px] text-ink-500">{nat.w}×{nat.h}</span>}
      </div>
    </div>
  );
}

function EmptyState({ inset }: { inset: Inset }) {
  return (
    <div className="relative flex min-h-0 flex-1 items-center justify-center" style={{ padding: `${inset.t}px ${inset.r}px ${inset.b}px ${inset.l}px` }}>
      <div className="max-w-sm text-center">
        <div className="glass mx-auto mb-4 flex size-14 items-center justify-center rounded-2xl">
          <Wand2 className="size-5 text-ink-400" />
        </div>
        <p className="text-[14px] font-medium text-ink-200">Nothing rendered yet</p>
        <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-500">
          Pick an engine, write a prompt, then press Generate<span className="pointer-coarse:hidden"> or Ctrl+Enter</span>. Live previews stream here while it samples.
        </p>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ status overlay

function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

const fmt = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`;
};

function StatusOverlay({ job, inset }: { job: JobState; inset: Inset }) {
  const now = useNow(true);
  const followLive = useRuntime((s) => s.followLive);
  const setRt = useRuntime((s) => s.set);
  const queued = job.status === 'queued';
  const pct = job.max ? job.value / job.max : 0;
  const elapsed = job.startedAt ? now - job.startedAt : now - job.queuedAt;
  const eta = job.stepMs && job.max ? job.stepMs * (job.max - job.value) : undefined;
  const label = queued ? 'Waiting in queue' : (job.nodeTitle && !job.nodeTitle.startsWith('studio:') ? job.nodeTitle : job.nodeClass) ?? 'Starting';
  const kindPrefix: Record<JobState['kind'], string> = {
    generate: '',
    upscale: 'Upscale · ',
    interrogate: 'Interrogate · ',
    modify: 'Modify · ',
    expand: 'Expand · ',
  };
  return (
    <div className="pointer-events-none absolute flex justify-center p-3" style={{ top: inset.t, left: inset.l, right: inset.r }}>
      <div className="glass pointer-events-auto w-[min(520px,100%)] rounded-2xl p-3" role="status" aria-live="polite">
        <div className="flex items-center justify-between gap-3 text-[12px]">
          <span className="flex min-w-0 items-center gap-2">
            <span className={cn('size-2 shrink-0 rounded-full', queued ? 'bg-ink-400' : 'animate-pulse bg-accent')} />
            <span className="truncate font-medium text-ink-100">{`${kindPrefix[job.kind]}${label}`}</span>
            {job.node && <span className="font-mono text-[11px] text-ink-500">#{job.node}</span>}
            {!queued && !followLive && (
              <button
                onClick={() => setRt({ followLive: true })}
                className="shrink-0 rounded-full border border-accent/60 px-2 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/10 pointer-coarse:py-1.5"
              >
                ● Live
              </button>
            )}
          </span>
          <span className="shrink-0 font-mono text-[11.5px] text-ink-300">
            {job.max > 0 && `${job.value}/${job.max} · `}
            {fmt(elapsed)}
            {eta !== undefined && <span className="text-ink-500"> · ETA {fmt(eta)}</span>}
            {job.stepMs && <span className="text-ink-500"> · {(job.stepMs / 1000).toFixed(2)} s/it</span>}
          </span>
        </div>
        <div className={cn('relative mt-2.5 h-1 overflow-hidden rounded-full bg-ink-700', (queued || job.max === 0) && 'shimmer')}>
          <div className="h-full rounded-full bg-accent transition-[width] duration-200" style={{ width: `${pct * 100}%` }} />
        </div>
        {!queued && <StageList job={job} now={now} />}
      </div>
    </div>
  );
}

/** Every step of the run so far: what it is, how long it took, and live progress for the current one. */
function StageList({ job, now }: { job: JobState; now: number }) {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem('studio-stage-details') !== '0';
    } catch {
      return true;
    }
  });
  const list = useRef<HTMLOListElement>(null);
  const stages = job.stages ?? [];
  // braces matter: scrollIntoView returns a Promise in current Chromium, and an effect must not return one
  useEffect(() => {
    list.current?.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }, [stages.length]);
  const flip = () => {
    setOpen(!open);
    try {
      localStorage.setItem('studio-stage-details', open ? '0' : '1');
    } catch {
      /* private window: just don't remember */
    }
  };
  return (
    <div className="mt-2.5">
      <button onClick={flip} aria-expanded={open} className="flex items-center gap-1 text-[11px] text-ink-400 hover:text-ink-200">
        <ChevronDown className={cn('size-3 transition-transform', !open && '-rotate-90')} />
        {stages.length} step{stages.length === 1 ? '' : 's'}
        {job.cached ? ` · ${job.cached} reused from the last run` : ''}
      </button>
      {open && (
        <ol ref={list} className="mt-1.5 max-h-48 space-y-0.5 overflow-y-auto pr-1 font-mono text-[11px]">
          {stages.map((s, i) => {
            const live = !s.end;
            const ms = (s.end ?? now) - s.start;
            return (
              <li key={`${s.node}-${i}`} className={cn('flex items-center gap-2', live ? 'text-ink-100' : 'text-ink-400')}>
                {live ? <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-accent" /> : <Check className="size-3 shrink-0 text-ink-500" />}
                <span className="min-w-0 flex-1 truncate font-sans text-[11.5px]" title={s.label}>
                  {s.label}
                </span>
                {s.max ? <span className="shrink-0 text-ink-500">{s.value}/{s.max}</span> : null}
                {/* a step under 50 ms is a setting change, not work: no time shown */}
                <span className="w-14 shrink-0 text-right">{live || ms >= 50 ? fmtDuration(ms) : ''}</span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

// --------------------------------------------------------------- export dock

function ExportDock({ result, compare, onDenoise }: { result: GenerationResult; compare?: GenerationResult; onDenoise: () => void }) {
  const notify = useRuntime((s) => s.notify);
  const setRt = useRuntime((s) => s.set);
  const restore = useStudio((s) => s.restoreFromResult);
  const img = result.images[0];

  const download = async () => {
    const blob = await comfy.fetchImageBlob(img);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = img.filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  const copyMeta = async () => {
    const meta = {
      profile: result.badge,
      seed: result.request.sampling.seed,
      createdAt: new Date(result.createdAt).toISOString(),
      durationMs: result.durationMs,
      images: result.images,
      request: result.request,
      // older library entries no longer store their graph: rebuild it from the same settings
      apiPrompt: result.apiPrompt ?? (result.request.profile in SIZE_STEP ? buildPrompt(result.request, result.request.sampling.seed).prompt : undefined),
    };
    try {
      await copyText(JSON.stringify(meta, null, 2));
      notify('info', 'Generation metadata copied as JSON');
    } catch (e) {
      notify('error', (e as Error).message);
    }
  };

  return (
    <div className="glass pointer-events-auto flex max-w-full items-center gap-1 overflow-x-auto rounded-xl p-1">
      <span className="px-2 font-mono text-[10.5px] font-semibold" style={{ color: badgeColor(result.badge) }}>
        {result.badge}
      </span>
      <div className="mx-0.5 h-4 w-px bg-white/10" />
      <Button size="sm" variant="ghost" onClick={download}>
        <Download className="size-3.5" /> <span className="max-xl:sr-only">Save</span>
      </Button>
      <UpscaleMenu result={result} />
      <Button size="sm" variant="ghost" onClick={() => addImageAsH3Reference(img)} title="Add this image as an H3 multi-reference (<Picture N>)">
        <ImagePlus className="size-3.5" /> <span className="max-xl:sr-only">H3 Ref</span>
      </Button>
      {compare && (
        <IconButton label="Close A/B compare" onClick={() => setRt({ compareId: null })}>
          <X className="size-3.5" />
        </IconButton>
      )}
      <Popover.Root>
        <Popover.Trigger asChild>
          <IconButton label="More actions">
            <Ellipsis className="size-3.5" />
          </IconButton>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content side="top" align="end" sideOffset={8} className="glass z-50 w-52 space-y-0.5 rounded-xl p-1.5 shadow-2xl">
            <div className="px-2.5 py-1.5 font-mono text-[10.5px] text-ink-500">
              seed {result.request.sampling.seed} · {(result.durationMs / 1000).toFixed(1)} s
            </div>
            <button
              type="button"
              onClick={() => (useRuntime.getState().addToDenoise(denoisePictures([{ ...result, images: [img] }])), onDenoise())}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-200 hover:bg-white/[0.06]"
            >
              <Wand2 className="size-3.5 text-ink-400" /> Denoise with Krea 2
            </button>
            <button
              type="button"
              onClick={() => (restore(result), notify('info', 'Settings restored from this image'))}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-200 hover:bg-white/[0.06]"
            >
              <Undo2 className="size-3.5 text-ink-400" /> Reuse settings
            </button>
            {!compare && (
              <button
                type="button"
                onClick={() => setRt({ compareId: result.id })}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-200 hover:bg-white/[0.06]"
              >
                <Columns2 className="size-3.5 text-ink-400" /> Pin for A/B compare
              </button>
            )}
            <button
              type="button"
              onClick={copyMeta}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-ink-200 hover:bg-white/[0.06]"
            >
              <Braces className="size-3.5 text-ink-400" /> Copy metadata JSON
            </button>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}

/** One-click upscale button + compact settings popover (Kandinsky ImageSR 2.0 or SeedVR2 7B). */
function UpscaleMenu({ result }: { result: GenerationResult }) {
  const u = useUpscale();
  const set = useUpscale.setState;
  const img = result.images[0];
  const isUpscaled = result.badge === 'UPSCALE' || result.badge === 'KANDINSKY-SR';
  const label = u.engine === 'kandinsky' ? `SR ${u.kandinskyScale}` : 'SeedVR2';
  return (
    <div className="inline-flex items-center">
      <Button
        size="sm"
        variant="ghost"
        className="rounded-r-none pr-1.5"
        onClick={() => void upscale(img, result.request)}
        disabled={isUpscaled}
        title={
          u.engine === 'kandinsky'
            ? `Kandinsky ImageSR 2.0 · ${u.kandinskyScale} · creativity ${u.kandinskyCreativity}`
            : `SeedVR2 7B · short side ${u.shortSide} · ${u.colorCorrection}`
        }
      >
        <ArrowUpRight className="size-3.5" /> <span className="max-2xl:sr-only">{label}</span>
      </Button>
      <Popover.Root>
        <Popover.Trigger asChild>
          <button
            aria-label="Upscale options"
            title="Upscale options (Kandinsky SR 2.0 / SeedVR2)"
            disabled={isUpscaled}
            className="inline-flex h-7 w-5 items-center justify-center rounded-r-md text-ink-400 transition-colors hover:bg-ink-800 hover:text-ink-100 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40 pointer-coarse:h-9 pointer-coarse:w-7"
          >
            <ChevronDown className="size-3" />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content side="top" align="center" sideOffset={8} collisionPadding={12} className="glass z-50 w-72 space-y-3 rounded-xl p-3 shadow-2xl">
            <div>
              <FieldLabel>Upscaler</FieldLabel>
              <Segmented<UpscaleEngine>
                className="w-full"
                size="sm"
                value={u.engine}
                onChange={(engine) => set({ engine })}
                options={[
                  { value: 'kandinsky', label: 'Kandinsky SR 2.0' },
                  { value: 'seedvr2', label: 'SeedVR2 7B' },
                ]}
              />
            </div>
            {u.engine === 'kandinsky' ? (
              <>
                <div>
                  <FieldLabel>Scale</FieldLabel>
                  <Segmented<'2x' | '4x'>
                    className="w-full"
                    size="sm"
                    value={u.kandinskyScale}
                    onChange={(kandinskyScale) => set({ kandinskyScale })}
                    options={[
                      { value: '2x', label: '2x' },
                      { value: '4x', label: '4x (Beast)' },
                    ]}
                  />
                </div>
                <SliderField
                  label="Creativity"
                  hint="6–8 crisp"
                  value={u.kandinskyCreativity}
                  onChange={(v) => set({ kandinskyCreativity: Math.round(v) })}
                  min={0}
                  max={8}
                  step={1}
                  accent="var(--color-sr)"
                />
                <Toggle checked={u.kandinskyDownsize} onChange={(kandinskyDownsize) => set({ kandinskyDownsize })} label="Downsize after SR" />
                {u.kandinskyDownsize && (
                  <SliderField
                    label="Target size"
                    value={u.kandinskyDownsizeMp}
                    onChange={(kandinskyDownsizeMp) => set({ kandinskyDownsizeMp })}
                    min={1}
                    max={16}
                    step={0.5}
                    format={(v) => `${v} MP`}
                    accent="var(--color-sr)"
                  />
                )}
              </>
            ) : (
              <>
                <SliderField
                  label="Short side"
                  value={u.shortSide}
                  onChange={(v) => set({ shortSide: Math.round(v / 16) * 16 })}
                  min={1024}
                  max={4096}
                  step={16}
                  format={(v) => `${v} px`}
                />
                <div>
                  <FieldLabel>Colour match</FieldLabel>
                  <Segmented<ColorCorrection>
                    className="w-full"
                    size="sm"
                    value={u.colorCorrection}
                    onChange={(colorCorrection) => set({ colorCorrection })}
                    options={[
                      { value: 'lab', label: 'LAB' },
                      { value: 'wavelet', label: 'Wavelet' },
                      { value: 'adain', label: 'AdaIN' },
                      { value: 'none', label: 'Off' },
                    ]}
                  />
                </div>
              </>
            )}
            <Button size="sm" variant="primary" className="w-full" onClick={() => void upscale(img, result.request)}>
              <ArrowUpRight className="size-3.5" /> Run {u.engine === 'kandinsky' ? `Kandinsky ${u.kandinskyScale}` : 'SeedVR2'}
            </Button>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
