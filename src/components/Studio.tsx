import * as Popover from '@radix-ui/react-popover';
import * as RTooltip from '@radix-ui/react-tooltip';
import { Cpu, Image as ImageIcon, Layers, LayoutGrid, PenLine, RefreshCw, ScanText, Settings2, SlidersHorizontal, Sparkles, Trash, Wand2, X } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import {
  browseFolder,
  comfy,
  type DesktopComfy,
  desktopComfy,
  desktopServer,
  detectComfyFolder,
  installEngine,
  openEngineOutput,
  saveDesktopComfy,
  setDesktopServer,
} from '@/services/comfyClient';
import { cancelAll, initGeneration, loadObjectInfo } from '@/services/generation';
import { useRuntime } from '@/store/studio';
import { Canvas, ImageActions, type Inset } from './Canvas';
import { Filmstrip } from './Filmstrip';
import { Composer, type Tool } from './Composer';
import { useEscape, useIsMobile, useMediaQuery } from './hooks';
import { RefModConflictDialogs } from './RefModConflict';
import { RefModsPanel } from './RefModsPanel';
import { EnginePills, EngineSettings } from './LeftSidebar';
import { Button, IconButton, Tip } from './ui/primitives';

// Lazy-loaded secondary views so initial Canvas + Composer load stays lean on LAN & mobile
const Gallery = lazy(() => import('./Gallery').then((m) => ({ default: m.Gallery })));
const DenoisePanel = lazy(() => import('./DenoisePanel').then((m) => ({ default: m.DenoisePanel })));
const InterrogatePanel = lazy(() => import('./InterrogatePanel').then((m) => ({ default: m.InterrogatePanel })));
const ExpandPanel = lazy(() => import('./ExpandPanel').then((m) => ({ default: m.ExpandPanel })));
const PreferencesPanel = lazy(() => import('./PreferencesPanel').then((m) => ({ default: m.PreferencesPanel })));

function PanelFallback() {
  return <div className="flex items-center justify-center p-8 text-[12px] text-ink-500">Loading…</div>;
}

export default function Studio() {
  useEffect(() => initGeneration(), []);

  // Esc cancels the studio's runs, unless a dialog or something else on the page used it to close (Ctrl+Enter: see Composer)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || (e.target as HTMLElement)?.closest?.('[role=dialog]')) return;
      const busy = Object.values(useRuntime.getState().jobs).some((j) => j.status === 'running' || j.status === 'queued');
      if (busy) void cancelAll();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const mobile = useIsMobile();
  const desk = useDesktop();
  const [view, setView] = useState<'canvas' | 'gallery'>('canvas');
  const [prefsOpen, setPrefsOpen] = useState(false);
  return (
    <RTooltip.Provider>
      <div className="relative flex h-dvh flex-col bg-ink-950">
        <TopBar desk={desk} floating={!mobile} view={view} setView={setView} onOpenPrefs={() => setPrefsOpen(true)} />
        {desk.launch && <Welcome launch={desk.launch} refresh={desk.refresh} />}
        {mobile ? <MobileViews /> : <DesktopShell view={view} setView={setView} prefsOpen={prefsOpen} setPrefsOpen={setPrefsOpen} />}
        <RefModConflictDialogs />
        <Toast />
      </div>
    </RTooltip.Provider>
  );
}

const TOOLS: { id: Tool; label: string; icon: typeof Cpu }[] = [
  { id: 'settings', label: 'Settings', icon: SlidersHorizontal },
  { id: 'refmods', label: 'RefMods', icon: Layers },
  { id: 'expand', label: 'Expand', icon: Sparkles },
  { id: 'interrogate', label: 'Interrogate', icon: ScanText },
  { id: 'denoise', label: 'Denoise', icon: Wand2 },
];

/** Everything the settings drawer holds, ordered from simple (Presets, Size) to advanced (Models & Sampling). */
function SettingsContent({ onOpenRefMods }: { onOpenRefMods: () => void }) {
  return <EngineSettings onOpenRefMods={onOpenRefMods} />;
}

function ToolContent({ tool, onLibrary, onGenerate, onOpenRefMods }: { tool: Tool; onLibrary: () => void; onGenerate: () => void; onOpenRefMods: () => void }) {
  if (tool === 'refmods') return <RefModsPanel />;
  if (tool === 'interrogate')
    return (
      <Suspense fallback={<PanelFallback />}>
        <InterrogatePanel onUse={() => {}} onGenerate={onGenerate} />
      </Suspense>
    );
  if (tool === 'expand')
    return (
      <Suspense fallback={<PanelFallback />}>
        <ExpandPanel onUse={() => {}} onGenerate={onGenerate} onOpenRefMods={onOpenRefMods} />
      </Suspense>
    );
  if (tool === 'preferences')
    return (
      <Suspense fallback={<PanelFallback />}>
        <PreferencesPanel />
      </Suspense>
    );
  if (tool === 'denoise')
    return (
      <Suspense fallback={<PanelFallback />}>
        <DenoisePanel onLibrary={onLibrary} />
      </Suspense>
    );
  return <SettingsContent onOpenRefMods={onOpenRefMods} />;
}

/** Height of an element, kept current (the composer grows with the negative prompt, the action pill comes and goes). */
function useHeight(initial: number): [(el: HTMLElement | null) => void, number] {
  const [h, setH] = useState(initial);
  const ro = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLElement | null) => {
    ro.current?.disconnect();
    if (!el) return;
    ro.current = new ResizeObserver(() => setH(el.getBoundingClientRect().height));
    ro.current.observe(el);
  }, []);
  return [ref, h];
}

/** Leaving the library ends its Select mode. */
function useEndSelect(inLibrary: boolean) {
  useEffect(() => {
    if (!inLibrary) useRuntime.getState().set({ librarySelect: false });
  }, [inLibrary]);
}

/** top of the floating chrome, under the floating top bar */
const TOP = 60;
const RAIL = 52;
const CARD = 340;

/**
 * Tablet / desktop, floating canvas: the image (or the library) fills the window. Over it float the top bar,
 * the tool rail with the open tool's card (left), the history column (right) and the prompt dock (bottom).
 * From 1280 px the image is fitted beside the open card; below that the card floats over it and ends above the prompt dock.
 */
function DesktopShell({
  view,
  setView,
  prefsOpen,
  setPrefsOpen,
}: {
  view: 'canvas' | 'gallery';
  setView: (v: 'canvas' | 'gallery') => void;
  prefsOpen: boolean;
  setPrefsOpen: (v: boolean) => void;
}) {
  const wide = useMediaQuery('(min-width: 1280px)');
  const [tool, setTool] = useState<Tool | null>(() => (matchMedia('(min-width: 1280px)').matches ? 'settings' : null));
  const [dock, dockH] = useHeight(140);
  const toggle = (t: Tool) => (setPrefsOpen(false), setTool((cur) => (cur === t ? null : t)));
  const openTool = (t: Tool) => {
    if (t === 'preferences') {
      setPrefsOpen(true);
      setTool(null);
    } else {
      setPrefsOpen(false);
      setTool(t);
    }
  };
  const openDenoise = () => (setPrefsOpen(false), setTool('denoise'), setView('canvas'));
  const openInterrogate = () => (setPrefsOpen(false), setTool('interrogate'), setView('canvas'));
  /** pick pictures for Denoise; a card that floats over the library would hide half of it */
  const openLibrary = () => {
    useRuntime.getState().set({ librarySelect: true });
    setView('gallery');
    if (!wide) setTool(null);
  };
  useEndSelect(view === 'gallery');
  const panelOpen = !!tool || prefsOpen;
  const closePanel = () => (setTool(null), setPrefsOpen(false));
  // beside the image the card is part of the page, so Esc cancels there as usual
  useEscape(panelOpen && !wide, closePanel);
  const inset: Inset = { t: TOP, r: view === 'canvas' ? 12 + 92 + 12 : 16, b: Math.min(dockH + 4, 240), l: 12 + RAIL + (panelOpen && wide ? 8 + CARD : 0) + 12 };
  const railBtn = (on: boolean) =>
    cn(
      'flex size-10 items-center justify-center rounded-xl transition-colors focus-visible:outline-2 focus-visible:outline-accent',
      on ? 'bg-white/12 text-ink-100' : 'text-ink-400 hover:bg-white/6 hover:text-ink-200',
    );
  const current = prefsOpen ? { id: 'preferences' as Tool, label: 'Preferences', icon: Settings2 } : TOOLS.find((t) => t.id === tool);
  return (
    <div className="relative min-h-0 flex-1 overflow-hidden">
      <div className="absolute inset-0 flex">
        {view === 'canvas' ? (
          <Canvas inset={inset} actions={false} onDenoise={openDenoise} />
        ) : (
          <Suspense fallback={<div className="stage-bg flex flex-1 items-center justify-center text-[13px] text-ink-500">Loading library…</div>}>
            <Gallery inset={inset} onOpen={() => setView('canvas')} onDenoise={openDenoise} />
          </Suspense>
        )}
      </div>

      <div className="pointer-events-none absolute left-3 z-20 flex gap-2" style={{ top: TOP, bottom: panelOpen && !wide ? dockH + 8 : 12 }}>
        <nav aria-label="Tools" className="glass pointer-events-auto flex flex-col items-center gap-1 self-start rounded-2xl p-1.5" style={{ width: RAIL }}>
          {TOOLS.map(({ id, label, icon: Icon }) => (
            <Tip key={id} label={label} side="right">
              <button aria-label={label} aria-pressed={!prefsOpen && tool === id} onClick={() => toggle(id)} className={railBtn(!prefsOpen && tool === id)}>
                <Icon className="size-[18px]" />
              </button>
            </Tip>
          ))}
        </nav>
        {panelOpen && current && (
          <aside aria-label={current.label} className="glass pointer-events-auto flex flex-col overflow-hidden rounded-2xl" style={{ width: CARD, ...(!wide && { background: 'rgb(16 16 19 / 0.97)' }) }}>
            <div className="flex h-11 shrink-0 items-center justify-between border-b border-white/[0.06] pl-4 pr-2">
              <h2 className="flex items-center gap-2 text-[13px] font-semibold">
                <current.icon className="size-4 text-ink-400" />
                {current.label}
              </h2>
              <IconButton label="Close panel" onClick={closePanel}>
                <X className="size-4" />
              </IconButton>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
              <ToolContent tool={current.id} onLibrary={openLibrary} onGenerate={() => setView('canvas')} onOpenRefMods={() => openTool('refmods')} />
            </div>
          </aside>
        )}
      </div>

      {view === 'canvas' && (
        <div className="pointer-events-none absolute bottom-3 right-3 z-20 flex flex-col" style={{ top: TOP }}>
          <Filmstrip layout="column" onDenoise={openDenoise} onInterrogate={openInterrogate} />
        </div>
      )}

      {/* centred in the free space between the left chrome and the history column */}
      <div ref={dock} className="pointer-events-none absolute bottom-0 z-20 flex flex-col items-center gap-2" style={{ left: inset.l - 16, right: inset.r - 16 }}>
        {view === 'canvas' && <ImageActions onDenoise={openDenoise} />}
        <div className="pointer-events-auto w-full">
          <Composer onTool={openTool} onGenerate={() => setView('canvas')} />
        </div>
      </div>
    </div>
  );
}

type MobileView = 'create' | 'settings' | 'refmods' | 'denoise' | 'interrogate' | 'expand' | 'gallery';

const MOBILE_SUBTOOLS: { id: 'expand' | 'interrogate' | 'denoise'; label: string; desc: string; icon: typeof Cpu }[] = [
  { id: 'expand', label: 'Expand', desc: 'Rewrite a seed into a full prompt', icon: Sparkles },
  { id: 'interrogate', label: 'Caption', desc: 'Interrogate or modify an image prompt', icon: ScanText },
  { id: 'denoise', label: 'Denoise', desc: 'Krea 2 img2img polish & SR', icon: Wand2 },
];

/** Phones: canvas + composer as the home view, comfortable 5-tab bar (Tools menu groups Expand / Caption / Denoise). */
function MobileViews() {
  const [view, setView] = useState<MobileView>('create');
  const [toolsOpen, setToolsOpen] = useState(false);
  const running = useRuntime((s) => Object.values(s.jobs).some((j) => j.status === 'running'));
  useEndSelect(view === 'gallery');
  const inSubTool = view === 'expand' || view === 'interrogate' || view === 'denoise';
  const activeSubTool = MOBILE_SUBTOOLS.find((t) => t.id === view);

  const tabBtn = (active: boolean) =>
    cn('relative flex h-14 flex-col items-center justify-center gap-1 text-[10.5px] font-medium', active ? 'text-ink-100' : 'text-ink-500');

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
        {view === 'create' && (
          <div className="flex min-h-0 flex-1 flex-col">
            <Canvas onDenoise={() => setView('denoise')} />
            <Filmstrip onDenoise={() => setView('denoise')} onInterrogate={() => setView('interrogate')} />
          </div>
        )}
        {view === 'settings' && (
          <>
            <div className="border-b border-ink-800 p-3">
              <EnginePills className="grid w-full grid-cols-2" />
            </div>
            <SettingsContent onOpenRefMods={() => setView('refmods')} />
            <Suspense fallback={<PanelFallback />}>
              <PreferencesPanel />
            </Suspense>
          </>
        )}
        {view === 'refmods' && <RefModsPanel />}
        {view === 'denoise' && (
          <Suspense fallback={<PanelFallback />}>
            <DenoisePanel onLibrary={() => (useRuntime.getState().set({ librarySelect: true }), setView('gallery'))} />
          </Suspense>
        )}
        {view === 'interrogate' && (
          <Suspense fallback={<PanelFallback />}>
            <InterrogatePanel onUse={() => setView('create')} onGenerate={() => setView('create')} />
          </Suspense>
        )}
        {view === 'expand' && (
          <Suspense fallback={<PanelFallback />}>
            <ExpandPanel onUse={() => setView('create')} onGenerate={() => setView('create')} onOpenRefMods={() => setView('refmods')} />
          </Suspense>
        )}
        {view === 'gallery' && (
          <Suspense fallback={<PanelFallback />}>
            <Gallery onOpen={() => setView('create')} onDenoise={() => setView('denoise')} />
          </Suspense>
        )}
      </div>
      {view === 'create' && <Composer onTool={(t) => setView(t === 'preferences' ? 'settings' : t)} />}
      <nav aria-label="Sections" className="grid shrink-0 grid-cols-5 border-t border-ink-800 bg-ink-900 pb-[env(safe-area-inset-bottom)]">
        <button type="button" onClick={() => setView('create')} aria-current={view === 'create' ? 'page' : undefined} className={tabBtn(view === 'create')}>
          <PenLine className="size-5" />
          Create
          {running && view !== 'create' && <span className="absolute right-[30%] top-2 size-2 animate-pulse rounded-full bg-ink-100" />}
        </button>
        <button type="button" onClick={() => setView('settings')} aria-current={view === 'settings' ? 'page' : undefined} className={tabBtn(view === 'settings')}>
          <SlidersHorizontal className="size-5" />
          Settings
        </button>
        <button type="button" onClick={() => setView('refmods')} aria-current={view === 'refmods' ? 'page' : undefined} className={tabBtn(view === 'refmods')}>
          <Layers className="size-5" />
          RefMods
        </button>
        <Popover.Root open={toolsOpen} onOpenChange={setToolsOpen}>
          <Popover.Trigger asChild>
            <button type="button" aria-current={inSubTool ? 'page' : undefined} className={tabBtn(inSubTool)}>
              {activeSubTool ? <activeSubTool.icon className="size-5" /> : <Sparkles className="size-5" />}
              {activeSubTool ? activeSubTool.label : 'Tools'}
              {inSubTool && <span className="absolute right-[28%] top-2 size-1.5 rounded-full bg-accent" />}
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content side="top" align="center" sideOffset={8} collisionPadding={12} className="glass z-50 w-64 space-y-1 rounded-2xl border border-white/15 bg-ink-900/95 p-2 shadow-2xl">
              {MOBILE_SUBTOOLS.map(({ id, label, desc, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setView(id);
                    setToolsOpen(false);
                  }}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors',
                    view === id ? 'bg-white/12 text-ink-100' : 'text-ink-300 hover:bg-white/[0.06]',
                  )}
                >
                  <Icon className="size-4 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium">{label}</div>
                    <div className="truncate text-[10.5px] text-ink-400">{desc}</div>
                  </div>
                </button>
              ))}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        <button type="button" onClick={() => setView('gallery')} aria-current={view === 'gallery' ? 'page' : undefined} className={tabBtn(view === 'gallery')}>
          <LayoutGrid className="size-5" />
          Library
        </button>
      </nav>
    </>
  );
}

type Desktop = { server: string | null; launch: DesktopComfy | null; refresh: () => void };

/** Desktop app only (null in a browser): the ComfyUI address and how the app starts ComfyUI. */
function useDesktop(): Desktop {
  const [server, setServer] = useState<string | null>(null);
  const [launch, setLaunch] = useState<DesktopComfy | null>(null);
  useEffect(() => void desktopServer().then(setServer), []);
  const refresh = () => void desktopComfy().then(setLaunch, () => {});
  useEffect(() => {
    if (server === null) return;
    refresh();
    const t = setInterval(refresh, 2000);
    return () => clearInterval(t);
  }, [server]);
  return { server, launch, refresh };
}

function TopBar({
  desk: { server, launch, refresh },
  floating,
  view,
  setView,
  onOpenPrefs,
}: {
  desk: Desktop;
  floating: boolean;
  view: 'canvas' | 'gallery';
  setView: (v: 'canvas' | 'gallery') => void;
  onOpenPrefs: () => void;
}) {
  const connection = useRuntime((s) => s.connection);
  const infoError = useRuntime((s) => s.objectInfoError);
  const [vram, setVram] = useState<{ used: number; total: number; name: string } | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const st = await comfy.getSystemStats();
        const d = st.devices?.[0];
        if (alive && d) setVram({ used: d.vram_total - d.vram_free, total: d.vram_total, name: d.name.replace(/^cuda:\d+\s*/, '').replace(/ : .*$/, '') });
      } catch {
        /* offline: the connection pill already says so */
      }
    };
    void poll();
    const t = setInterval(poll, 4000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const color = connection === 'open' ? 'bg-emerald-400' : connection === 'closed' ? 'bg-danger' : 'animate-pulse bg-amber-400';

  return (
    <header
      className={cn(
        'flex shrink-0 items-center justify-between gap-3 px-4 pt-[env(safe-area-inset-top)] max-md:px-3',
        // desktop: floats over the stage, with a soft fade so it reads over any image
        floating ? 'pointer-events-none absolute inset-x-0 top-0 z-30 h-[60px] bg-gradient-to-b from-ink-950/80 to-transparent px-3 [&>*]:pointer-events-auto' : 'border-b border-ink-800 bg-ink-950 [&>*]:h-11',
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="flex shrink-0 items-center gap-2 text-[13.5px] font-semibold tracking-tight">
          <span className="flex size-7 items-center justify-center rounded-[9px] bg-ink-100 text-ink-950 max-md:hidden">
            <Wand2 className="size-3.5" />
          </span>
          <span>
            Comfy<span className="text-ink-400">Studio</span>
          </span>
        </span>
        <EnginePills className="ml-1 max-md:hidden" />
      </div>
      {floating && (
        <div role="tablist" aria-label="View" className="glass flex items-center gap-0.5 rounded-xl p-1 max-md:hidden">
          <button
            type="button"
            role="tab"
            aria-selected={view === 'canvas'}
            onClick={() => setView('canvas')}
            className={cn(
              'flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium transition-colors',
              view === 'canvas' ? 'bg-white/10 text-ink-100' : 'text-ink-400 hover:text-ink-200',
            )}
          >
            <ImageIcon className="size-3.5" /> Canvas
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'gallery'}
            onClick={() => setView('gallery')}
            className={cn(
              'flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium transition-colors',
              view === 'gallery' ? 'bg-white/10 text-ink-100' : 'text-ink-400 hover:text-ink-200',
            )}
          >
            <LayoutGrid className="size-3.5" /> Library
          </button>
        </div>
      )}
      <div className={cn('flex items-center gap-2 max-md:gap-1', floating && 'glass h-9 rounded-xl pl-2.5 pr-1')}>
        {infoError && <span className="max-w-64 truncate text-[11px] text-danger max-md:hidden" title={infoError}>object_info: {infoError}</span>}
        {vram && (
          <span className="flex items-center gap-1.5 whitespace-nowrap font-mono text-[11px] text-ink-400 max-md:mr-1" title={vram.name}>
            <Cpu className="size-3 max-md:hidden" />
            {(vram.used / 2 ** 30).toFixed(1)}/{(vram.total / 2 ** 30).toFixed(0)} GB
          </span>
        )}
        <IconButton
          label="Unload models and free VRAM"
          onClick={async () => {
            await comfy.freeMemory(true);
            useRuntime.getState().notify('info', 'Asked ComfyUI to unload models');
          }}
        >
          <Trash className="size-3.5" />
        </IconButton>
        <IconButton
          label="Refresh models"
          onClick={async () => {
            setRefreshing(true);
            await loadObjectInfo(true);
            setRefreshing(false);
          }}
        >
          <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />
        </IconButton>
        {floating && (
          <IconButton label="Preferences (Camera EXIF)" onClick={onOpenPrefs} className="max-md:hidden">
            <Settings2 className="size-3.5" />
          </IconButton>
        )}
        {server !== null ? (
          <ServerPicker
            server={server}
            launch={launch}
            onLaunchChange={refresh}
            color={color}
            label={
              connection === 'open'
                ? 'Connected'
                : launch?.setup.running
                ? 'Setting up engine…'
                : launch?.status === 'starting'
                  ? 'Starting ComfyUI…'
                  : launch?.status === 'exited'
                    ? 'ComfyUI stopped'
                    : connection === 'closed'
                      ? 'Offline'
                      : 'Reconnecting…'
            }
          />
        ) : (
          <span className="flex items-center gap-1.5 rounded-full border border-ink-700 px-2.5 py-1 text-[11px] text-ink-300 max-md:border-0 max-md:px-1.5">
            <span className={cn('size-1.5 rounded-full max-md:size-2', color)} />
            <span className="max-md:sr-only">{connection === 'open' ? 'Connected' : connection === 'closed' ? 'Offline' : 'Reconnecting…'}</span>
          </span>
        )}
      </div>
    </header>
  );
}

const DEFAULT_SERVER = 'http://127.0.0.1:8188';

/** Desktop app only: the connection pill opens a field for the ComfyUI address (the relay saves it, then the app reloads). */
function ServerPicker({ server, launch, onLaunchChange, color, label }: { server: string; launch: DesktopComfy | null; onLaunchChange: () => void; color: string; label: string }) {
  const [value, setValue] = useState(server);
  const save = async (e: { preventDefault(): void }) => {
    e.preventDefault();
    try {
      await setDesktopServer(value.trim());
      window.location.reload();
    } catch (err) {
      useRuntime.getState().notify('error', (err as Error).message);
    }
  };
  return (
    <Popover.Root>
      <Popover.Trigger className="flex items-center gap-1.5 rounded-full border border-ink-700 px-2.5 py-1 text-[11px] text-ink-300 hover:border-ink-500 focus-visible:outline-2 focus-visible:outline-accent" title={`ComfyUI server: ${server}`}>
        <span className={cn('size-1.5 rounded-full', color)} />
        {label}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} collisionPadding={8} className="z-50 max-h-[calc(100dvh-4rem)] w-96 overflow-y-auto rounded-lg border border-ink-700 bg-ink-900 p-3 shadow-xl">
          <form onSubmit={save} className="space-y-2">
            <label htmlFor="server-url" className="block text-[11.5px] font-medium text-ink-200">
              ComfyUI server
            </label>
            <input
              id="server-url"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={DEFAULT_SERVER}
              spellCheck={false}
              className="w-full rounded-md border border-ink-700 bg-ink-950 px-2.5 py-1.5 font-mono text-[12px] text-ink-100 outline-none focus:border-ink-500"
            />
            <p className="text-[11px] text-ink-500">This PC: {DEFAULT_SERVER}. Another PC: its LAN address, with ComfyUI started with --listen.</p>
            <div className="flex justify-end gap-1.5">
              <Button type="button" size="sm" variant="ghost" onClick={() => setValue(DEFAULT_SERVER)}>
                This PC
              </Button>
              <Button type="submit" size="sm" variant="primary">
                Connect
              </Button>
            </div>
          </form>
          {launch && (
            <>
              <div className="mt-3 border-t border-ink-800 pt-3">
                <EngineSetup launch={launch} onChange={onLaunchChange} />
              </div>
              <LaunchFolder launch={launch} onChange={onLaunchChange} />
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const LAUNCH_STATUS: Record<DesktopComfy['status'], [string, string]> = {
  off: ['bg-ink-500', 'Not running'],
  starting: ['animate-pulse bg-amber-400', 'Starting… (models load on first use)'],
  running: ['bg-emerald-400', 'Running, started by this app'],
  external: ['bg-emerald-400', 'Running, started outside this app (EZi, a .bat)'],
  exited: ['bg-danger', 'Stopped on its own'],
};

/** Desktop app: point at a ComfyUI folder and the app starts ComfyUI itself (and stops it on exit). */
function LaunchFolder({ launch, onChange }: { launch: DesktopComfy; onChange: () => void }) {
  const notify = useRuntime((s) => s.notify);
  const [folder, setFolder] = useState(launch.folder);
  const [args, setArgs] = useState(launch.args);
  const [found, setFound] = useState<{ launchers: { name: string; args: string }[]; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // check the folder as it is typed or picked, and offer the flags of its own .bat launchers
  useEffect(() => {
    if (!folder.trim()) return setFound(null);
    let live = true;
    const t = setTimeout(
      () =>
        detectComfyFolder(folder).then(
          (r) => {
            if (!live) return;
            setFound({ launchers: r.launchers });
            // the launcher with the most flags is usually the tuned one (attention backend, --fast ...)
            setArgs((a) => a || ([...r.launchers].sort((x, y) => y.args.length - x.args.length)[0]?.args ?? ''));
          },
          (e) => live && setFound({ launchers: [], error: (e as Error).message }),
        ),
      350,
    );
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [folder]);

  const apply = async (nextFolder: string) => {
    setBusy(true);
    try {
      await saveDesktopComfy({ engine: false, models: launch.models, folder: nextFolder, args });
      notify('info', nextFolder ? 'Saved. ComfyUI starts with the app from now on.' : 'The app no longer starts ComfyUI.');
    } catch (e) {
      notify('error', (e as Error).message);
    }
    setBusy(false);
    onChange();
  };
  const [dot, text] = LAUNCH_STATUS[launch.status];

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void apply(folder.trim());
      }}
      className="mt-3 space-y-2 border-t border-ink-800 pt-3"
    >
      <label htmlFor="comfy-folder" className="block text-[11.5px] font-medium text-ink-200">
        Start ComfyUI from a folder
      </label>
      <p className="text-[11px] text-ink-500">The app starts ComfyUI when it opens and stops it when it closes. If ComfyUI is already running, it just connects.</p>
      {!launch.local && <p className="text-[11px] text-amber-300">Only for ComfyUI on this PC: connect to http://127.0.0.1:8188 first.</p>}
      <div className="flex gap-1.5">
        <input
          id="comfy-folder"
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
          placeholder="C:\ComfyUI_windows_portable"
          spellCheck={false}
          className="min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-950 px-2.5 py-1.5 font-mono text-[12px] text-ink-100 outline-none focus:border-ink-500"
        />
        <Button type="button" size="sm" variant="outline" onClick={() => void browseFolder('Pick your ComfyUI folder').then((p) => p && setFolder(p), (e) => notify('error', (e as Error).message))}>
          Browse…
        </Button>
      </div>
      {found?.error && <p className="text-[11px] text-danger">{found.error}</p>}
      {found && found.launchers.length > 0 && (
        <select
          aria-label="Copy flags from a launcher"
          value={found.launchers.find((l) => l.args === args)?.name ?? ''}
          onChange={(e) => setArgs(found.launchers.find((l) => l.name === e.target.value)?.args ?? args)}
          className="w-full rounded-md border border-ink-700 bg-ink-950 px-2 py-1.5 text-[12px] text-ink-200 outline-none focus:border-ink-500"
        >
          <option value="">Flags from a launcher…</option>
          {found.launchers.map((l) => (
            <option key={l.name} value={l.name}>
              {l.name}
            </option>
          ))}
        </select>
      )}
      <label htmlFor="comfy-args" className="sr-only">
        ComfyUI flags
      </label>
      <input
        id="comfy-args"
        value={args}
        onChange={(e) => setArgs(e.target.value)}
        placeholder="Extra flags (optional), e.g. --fast fp16_accumulation"
        spellCheck={false}
        className="w-full rounded-md border border-ink-700 bg-ink-950 px-2.5 py-1.5 font-mono text-[12px] text-ink-100 outline-none focus:border-ink-500"
      />
      {launch.folder && (
        <div className="space-y-1">
          <p className="flex items-center gap-1.5 text-[11px] text-ink-300">
            <span className={cn('size-1.5 shrink-0 rounded-full', dot)} />
            {text}
          </p>
          {launch.log && launch.status !== 'running' && (
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-ink-950 p-2 font-mono text-[10.5px] text-ink-400">{launch.log}</pre>
          )}
          {launch.status === 'exited' && <p className="break-all text-[10.5px] text-ink-500">Full log: {launch.logPath}</p>}
        </div>
      )}
      <div className="flex justify-end gap-1.5">
        {launch.folder && (
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => (setFolder(''), void apply(''))}>
            Forget folder
          </Button>
        )}
        <Button type="submit" size="sm" variant="primary" disabled={busy || !launch.local || !folder.trim() || !!found?.error}>
          {launch.status === 'exited' || launch.status === 'off' ? 'Save & start' : 'Save'}
        </Button>
      </div>
    </form>
  );
}

/** Desktop app: the built-in engine (a private ComfyUI the app downloads and runs), set up from a models folder. */
function EngineSetup({ launch, onChange, intro = true }: { launch: DesktopComfy; onChange: () => void; intro?: boolean }) {
  const notify = useRuntime((s) => s.notify);
  const [models, setModels] = useState(launch.models);
  const [busy, setBusy] = useState(false);
  const { setup } = launch;
  const active = launch.engine && launch.engineInstalled;

  const go = async () => {
    setBusy(true);
    try {
      if (!launch.engineInstalled || setup.error) await installEngine(models.trim(), launch.engine ? launch.args : '');
      else await saveDesktopComfy({ engine: true, models: models.trim(), folder: '', args: launch.engine ? launch.args : '' });
    } catch (e) {
      notify('error', (e as Error).message);
    }
    setBusy(false);
    onChange();
  };
  const [dot, text] = LAUNCH_STATUS[launch.status];

  return (
    <div className="space-y-2">
      <p className="text-[11.5px] font-medium text-ink-200">Built-in engine</p>
      {intro && (
        <p className="text-[11px] text-ink-500">
          Runs ComfyUI {launch.comfyVersion} privately inside the app, so no separate ComfyUI is needed. The first setup downloads about 5 GB (Python, PyTorch with CUDA, ComfyUI) and takes a while.
        </p>
      )}
      <label htmlFor="engine-models" className="block text-[11px] text-ink-400">
        Models folder
      </label>
      <p className="-mt-1 text-[10.5px] leading-snug text-ink-500">
        Your ComfyUI models folder is used as it is. An empty folder gets the Krea 2 models downloaded into it (about 19 GB more).
      </p>
      <div className="flex gap-1.5">
        <input
          id="engine-models"
          value={models}
          onChange={(e) => setModels(e.target.value)}
          placeholder="D:\ComfyUI\models, or an empty folder"
          spellCheck={false}
          disabled={setup.running}
          className="min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-950 px-2.5 py-1.5 font-mono text-[12px] text-ink-100 outline-none focus:border-ink-500 disabled:opacity-60"
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={setup.running}
          onClick={() => void browseFolder('Pick your ComfyUI models folder, or an empty folder for the Krea 2 download').then((p) => p && setModels(p), (e) => notify('error', (e as Error).message))}
        >
          Browse…
        </Button>
      </div>
      {setup.running && (
        <div className="space-y-1" role="status">
          <p className="flex items-center gap-1.5 text-[11.5px] text-ink-200">
            <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-amber-400" />
            {setup.step}…
          </p>
          {launch.setupLog && <pre className="max-h-28 overflow-auto whitespace-pre-wrap rounded-md bg-ink-950 p-2 font-mono text-[10.5px] text-ink-500">{launch.setupLog}</pre>}
        </div>
      )}
      {setup.error && !setup.running && (
        <div className="space-y-1" role="alert">
          <p className="text-[11.5px] text-danger">{setup.error}</p>
          {launch.setupLog && <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-ink-950 p-2 font-mono text-[10.5px] text-ink-400">{launch.setupLog}</pre>}
          <p className="break-all text-[10.5px] text-ink-500">Full log: {launch.engineDir}\setup.log</p>
        </div>
      )}
      {active && !setup.running && (
        <div className="space-y-1">
          <p className="flex items-center gap-1.5 text-[11px] text-ink-300">
            <span className={cn('size-1.5 shrink-0 rounded-full', dot)} />
            {launch.status === 'running' ? 'Running' : text}
          </p>
          {launch.log && launch.status !== 'running' && <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-ink-950 p-2 font-mono text-[10.5px] text-ink-400">{launch.log}</pre>}
        </div>
      )}
      <div className="flex justify-end gap-1.5">
        {launch.engineInstalled && (
          <Button type="button" size="sm" variant="ghost" onClick={() => void openEngineOutput().catch((e) => notify('error', (e as Error).message))}>
            Open outputs
          </Button>
        )}
        {!setup.running && (
          <Button type="button" size="sm" variant="primary" disabled={busy || !models.trim() || (active && models.trim() === launch.models)} onClick={() => void go()}>
            {!launch.engineInstalled || setup.error ? 'Download & set up' : active ? 'Save' : 'Use built-in engine'}
          </Button>
        )}
      </div>
    </div>
  );
}

/** First run of the desktop app with nothing to talk to: set up the built-in engine or use an own ComfyUI. */
function Welcome({ launch, refresh }: { launch: DesktopComfy; refresh: () => void }) {
  const connection = useRuntime((s) => s.connection);
  const [dismissed, setDismissed] = useState(false);
  const unconfigured = !launch.engine && !launch.folder && launch.status === 'off';
  // an engine set up at an older ComfyUI release counts as not installed: offer the update
  const settingUp = launch.setup.running || (launch.engine && (launch.status === 'starting' || !!launch.setup.error || !launch.engineInstalled));
  if (dismissed || connection === 'open' || !(unconfigured || settingUp)) return null;
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/80 p-4 backdrop-blur-sm">
      <div role="dialog" aria-labelledby="welcome-title" className="w-full max-w-lg space-y-4 rounded-xl border border-ink-700 bg-ink-900 p-5 shadow-2xl">
        <div>
          <h2 id="welcome-title" className="text-[15px] font-semibold">
            Set up Comfy<span className="text-accent">Studio</span>
          </h2>
          <p className="mt-1 text-[12px] text-ink-400">Comfy Studio needs an engine to generate images. Install the built-in one, or use a ComfyUI you already run.</p>
        </div>
        <div className="rounded-lg border border-ink-700 p-3">
          <EngineSetup launch={launch} onChange={refresh} />
        </div>
        {!settingUp && (
          <p className="text-[11.5px] text-ink-500">
            Already have ComfyUI? Start it as usual, or click the connection pill (top right) to connect to it or let the app start it from its folder.
          </p>
        )}
        {launch.engine && launch.status === 'starting' && <p className="text-[11.5px] text-ink-400">Engine installed. Starting it… the first start takes a minute.</p>}
        <div className="flex justify-end">
          <Button size="sm" variant="ghost" onClick={() => setDismissed(true)}>
            {settingUp ? 'Hide' : 'Not now'}
          </Button>
        </div>
      </div>
    </div>
  );
}

function Toast() {
  const toast = useRuntime((s) => s.toast);
  const set = useRuntime((s) => s.set);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => set({ toast: null }), toast.kind === 'error' ? 9000 : 3000);
    return () => clearTimeout(t);
  }, [toast, set]);
  if (!toast) return null;
  return (
    <div
      role={toast.kind === 'error' ? 'alert' : 'status'}
      onClick={() => set({ toast: null })}
      className={cn(
        'fixed bottom-6 left-1/2 z-50 max-w-[min(640px,90vw)] max-md:bottom-auto max-md:top-[calc(env(safe-area-inset-top)+3.25rem)] max-md:w-[92vw] -translate-x-1/2 cursor-pointer whitespace-pre-wrap rounded-lg border px-4 py-2.5 text-[12.5px] shadow-2xl',
        toast.kind === 'error' ? 'border-danger/50 bg-[#2a1214] text-[#ffc9c9]' : 'border-ink-600 bg-ink-800 text-ink-100',
      )}
    >
      {toast.text}
    </div>
  );
}
