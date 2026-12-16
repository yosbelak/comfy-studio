import * as Popover from '@radix-ui/react-popover';
import * as RTooltip from '@radix-ui/react-tooltip';
import { Ellipsis, PenLine, LayoutGrid, SlidersHorizontal, X } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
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
import { cancelAll, generate, initGeneration, loadObjectInfo } from '@/services/generation';
import { useRuntime } from '@/store/studio';
import { Canvas, ImageActions, type Inset } from './Canvas';
import { DenoisePanel } from './DenoisePanel';
import { ExpandPanel } from './ExpandPanel';
import { Filmstrip } from './Filmstrip';
import { Composer, type Tool } from './Composer';
import { Gallery } from './Gallery';
import { useIsMobile, useMediaQuery } from './hooks';
import { InterrogatePanel } from './InterrogatePanel';
import { PreferencesPanel } from './PreferencesPanel';
import { EnginePills, EngineSettings, PresetList } from './LeftSidebar';
import { DimensionsPanel, LoraStack, SamplingPanel } from './RightDeck';
import { Button, IconButton } from './ui/primitives';

export default function Studio() {
  useEffect(() => initGeneration(), []);

  // global shortcuts: Ctrl+Enter generate, Esc cancel (outside dialogs)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('[role=dialog]')) return;
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        void generate(1);
      } else if (e.key === 'Escape') {
        const busy = Object.values(useRuntime.getState().jobs).some((j) => j.status === 'running' || j.status === 'queued');
        if (busy) void cancelAll();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const mobile = useIsMobile();
  const desk = useDesktop();
  return (
    <RTooltip.Provider>
      <div className="relative flex h-dvh flex-col bg-ink-950">
        {desk.launch && <Welcome launch={desk.launch} refresh={desk.refresh} />}
        {mobile ? <MobileViews desk={desk} /> : <DesktopShell desk={desk} />}
        <Toast />
      </div>
    </RTooltip.Provider>
  );
}

/** The four working tools, as labelled tabs. Preferences opens from the "more" menu and has no tab. */
const TOOLS: { id: Tool; label: string }[] = [
  { id: 'settings', label: 'Settings' },
  { id: 'denoise', label: 'Denoise' },
  { id: 'interrogate', label: 'Describe' },
  { id: 'expand', label: 'Expand' },
];

function ToolTabs({ tool, onChange }: { tool: Tool; onChange: (t: Tool) => void }) {
  return (
    <nav aria-label="Tools" className="flex min-w-0 gap-0.5 overflow-x-auto">
      {TOOLS.map(({ id, label }) => (
        <button
          key={id}
          aria-pressed={tool === id}
          onClick={() => onChange(id)}
          className={cn(
            'h-8 shrink-0 rounded-lg px-2.5 text-[12.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:h-10 pointer-coarse:px-3',
            tool === id ? 'bg-white/10 text-ink-100' : 'text-ink-400 hover:bg-white/5 hover:text-ink-200',
          )}
        >
          {label}
        </button>
      ))}
    </nav>
  );
}

/** Everything the settings tab holds: what you change often first, the sampler last. */
function SettingsContent() {
  return (
    <>
      <EngineSettings />
      <DimensionsPanel />
      <LoraStack />
      <PresetList />
      <SamplingPanel />
    </>
  );
}

function ToolContent({ tool }: { tool: Tool }) {
  if (tool === 'interrogate') return <InterrogatePanel onUse={() => {}} />;
  if (tool === 'expand') return <ExpandPanel onUse={() => {}} />;
  if (tool === 'preferences') return <PreferencesPanel />;
  if (tool === 'denoise') return <DenoisePanel />;
  return <SettingsContent />;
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

/** top of the floating chrome, under the floating top bar */
const TOP = 60;
const CARD = 360;
const TOOL_KEY = 'studio-tool';

/** The open tool survives a reload; closed (the image and the prompt, nothing else) is the default. */
function useOpenTool(): [Tool | null, (t: Tool | null) => void] {
  const [tool, setToolState] = useState<Tool | null>(() => {
    try {
      const v = localStorage.getItem(TOOL_KEY) as Tool | null;
      return v && [...TOOLS.map((t) => t.id), 'preferences'].includes(v) ? v : null;
    } catch {
      return null;
    }
  });
  const setTool = (t: Tool | null) => {
    setToolState(t);
    try {
      if (t) localStorage.setItem(TOOL_KEY, t);
      else localStorage.removeItem(TOOL_KEY);
    } catch {
      /* private mode: just not remembered */
    }
  };
  return [tool, setTool];
}

/**
 * Tablet / desktop: the image fills the window. Over it float the top bar (Create / Library, engine, status),
 * a history strip and the prompt dock at the bottom, and one tools drawer on the right that opens on demand.
 * From 1280 px the image is fitted beside the drawer; below that the drawer floats over it.
 */
function DesktopShell({ desk }: { desk: Desktop }) {
  const wide = useMediaQuery('(min-width: 1280px)');
  const [tool, setTool] = useOpenTool();
  const [view, setView] = useState<'canvas' | 'gallery'>('canvas');
  const [dock, dockH] = useHeight(140);
  const openDenoise = () => (setTool('denoise'), setView('canvas'));
  const inset: Inset = { t: TOP, r: 16 + (tool && wide ? CARD + 12 : 0), b: Math.min(dockH + 4, 280), l: 16 };
  const tab = (id: 'canvas' | 'gallery', label: string) => (
    <button
      key={id}
      aria-pressed={view === id}
      onClick={() => setView(id)}
      className={cn(
        'h-8 rounded-lg px-3 text-[12.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent',
        view === id ? 'bg-white/10 text-ink-100' : 'text-ink-400 hover:bg-white/5 hover:text-ink-200',
      )}
    >
      {label}
    </button>
  );
  return (
    <div className="relative min-h-0 flex-1 overflow-hidden">
      <div className="absolute inset-0 flex">
        {view === 'canvas' ? <Canvas inset={inset} actions={false} onDenoise={openDenoise} /> : <Gallery inset={inset} onOpen={() => setView('canvas')} />}
      </div>

      <TopBar
        desk={desk}
        floating
        onPreferences={() => setTool('preferences')}
        nav={<div className="flex gap-0.5">{[tab('canvas', 'Create'), tab('gallery', 'Library')]}</div>}
        actions={
          <button
            aria-pressed={!!tool}
            onClick={() => setTool(tool ? null : 'settings')}
            className={cn(
              'flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent',
              tool ? 'bg-white/10 text-ink-100' : 'text-ink-300 hover:bg-white/5 hover:text-ink-100',
            )}
          >
            <SlidersHorizontal className="size-3.5" /> Settings
          </button>
        }
      />

      {tool && (
        <aside aria-label="Tools" className="glass pointer-events-auto absolute bottom-3 right-3 z-20 flex flex-col overflow-hidden rounded-2xl" style={{ top: TOP, width: CARD }}>
          <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-white/[0.06] pl-2 pr-2">
            {tool === 'preferences' ? <h2 className="pl-2 text-[13px] font-semibold">Preferences</h2> : <ToolTabs tool={tool} onChange={setTool} />}
            <IconButton label="Close panel" onClick={() => setTool(null)}>
              <X className="size-4" />
            </IconButton>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <ToolContent tool={tool} />
          </div>
        </aside>
      )}

      {/* centred in the free space left of the drawer */}
      <div ref={dock} className="pointer-events-none absolute bottom-0 z-20 flex flex-col items-center gap-2" style={{ left: inset.l - 16, right: inset.r - 16 }}>
        {view === 'canvas' && <ImageActions onDenoise={openDenoise} />}
        {view === 'canvas' && (
          <div className="pointer-events-auto max-w-full">
            <Filmstrip layout="strip" />
          </div>
        )}
        <div className="pointer-events-auto w-full">
          <Composer onTool={setTool} onGenerate={() => setView('canvas')} />
        </div>
      </div>
    </div>
  );
}

type MobileView = 'create' | 'library' | 'tools';

const MOBILE_TABS: { id: MobileView; label: string; icon: typeof PenLine }[] = [
  { id: 'create', label: 'Create', icon: PenLine },
  { id: 'library', label: 'Library', icon: LayoutGrid },
  { id: 'tools', label: 'Tools', icon: SlidersHorizontal },
];

/** Phones: canvas + composer as the home view, Library and Tools one tap away. */
function MobileViews({ desk }: { desk: Desktop }) {
  const [view, setView] = useState<MobileView>('create');
  const [tool, setTool] = useState<Tool>('settings');
  const running = useRuntime((s) => Object.values(s.jobs).some((j) => j.status === 'running'));
  const openTool = (t: Tool) => (setTool(t), setView('tools'));
  return (
    <>
      <TopBar desk={desk} floating={false} onPreferences={() => openTool('preferences')} />
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
        {view === 'create' && (
          <div className="flex min-h-0 flex-1 flex-col">
            <Canvas onDenoise={() => openTool('denoise')} />
            <Filmstrip />
          </div>
        )}
        {view === 'library' && <Gallery onOpen={() => setView('create')} />}
        {view === 'tools' && (
          <>
            <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-ink-800 bg-ink-900 px-2 py-1.5">
              {tool === 'preferences' ? <h2 className="px-2 text-[13px] font-semibold">Preferences</h2> : <ToolTabs tool={tool} onChange={setTool} />}
            </div>
            {tool === 'settings' && (
              <div className="border-b border-ink-800 p-3">
                <EnginePills className="grid w-full grid-cols-2" />
              </div>
            )}
            <ToolContent tool={tool} />
          </>
        )}
      </div>
      {view === 'create' && <Composer onTool={openTool} />}
      <nav aria-label="Sections" className="grid shrink-0 grid-cols-3 border-t border-ink-800 bg-ink-900 pb-[env(safe-area-inset-bottom)]">
        {MOBILE_TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            onClick={() => setView(id)}
            aria-current={view === id ? 'page' : undefined}
            className={cn('relative flex h-14 flex-col items-center justify-center gap-1 text-[10.5px] font-medium', view === id ? 'text-ink-100' : 'text-ink-500')}
          >
            <Icon className="size-5" />
            {label}
            {id === 'create' && running && view !== 'create' && <span className="absolute right-[40%] top-2 size-2 animate-pulse rounded-full bg-ink-100" />}
          </button>
        ))}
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

/** Rarely used actions, out of the top bar. */
function MoreMenu({ onPreferences }: { onPreferences: () => void }) {
  const [open, setOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const item = 'flex h-9 w-full items-center rounded-md px-2.5 text-left text-[12.5px] text-ink-200 hover:bg-white/8 focus-visible:outline-2 focus-visible:outline-accent';
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <IconButton label="More">
          <Ellipsis className="size-4" />
        </IconButton>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} collisionPadding={8} className="glass z-50 w-56 rounded-xl p-1 shadow-xl">
          <button
            className={item}
            onClick={async () => {
              setOpen(false);
              await comfy.freeMemory(true);
              useRuntime.getState().notify('info', 'Asked ComfyUI to unload models');
            }}
          >
            Free VRAM
          </button>
          <button
            className={item}
            disabled={refreshing}
            onClick={async () => {
              setRefreshing(true);
              await loadObjectInfo(true);
              setRefreshing(false);
              setOpen(false);
            }}
          >
            {refreshing ? 'Refreshing models…' : 'Refresh models'}
          </button>
          <button className={item} onClick={() => (setOpen(false), onPreferences())}>
            Preferences
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function TopBar({
  desk: { server, launch, refresh },
  floating,
  nav,
  actions,
  onPreferences,
}: {
  desk: Desktop;
  floating: boolean;
  nav?: ReactNode;
  actions?: ReactNode;
  onPreferences: () => void;
}) {
  const connection = useRuntime((s) => s.connection);
  const infoError = useRuntime((s) => s.objectInfoError);
  const [vram, setVram] = useState<{ used: number; total: number; name: string } | null>(null);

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
        floating
          ? // desktop: floats over the stage, with a soft fade so it reads over any image
            'pointer-events-none absolute inset-x-0 top-0 z-30 grid h-[60px] grid-cols-[1fr_auto_1fr] items-center gap-3 bg-gradient-to-b from-ink-950/80 to-transparent px-3 [&>*]:pointer-events-auto'
          : 'flex shrink-0 items-center justify-between gap-1 border-b border-ink-800 bg-ink-950 px-3 pt-[env(safe-area-inset-top)] [&>*]:h-11',
      )}
    >
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex shrink-0 items-center gap-2 text-[13.5px] font-semibold tracking-tight">
          Comfy<span className="-ml-1.5 text-ink-400">Studio</span>
        </span>
        {nav && <div className="glass flex rounded-xl p-1">{nav}</div>}
      </div>
      {floating && <EnginePills />}
      <div className={cn('flex items-center gap-2 max-md:gap-1', floating && 'glass h-10 justify-self-end rounded-xl pl-3 pr-1')}>
        {infoError && <span className="max-w-80 truncate text-[11.5px] text-danger max-md:hidden" title={infoError}>object_info: {infoError}</span>}
        {vram && (
          <span className="whitespace-nowrap font-mono text-[11px] text-ink-400 max-md:mr-1" title={`${vram.name} · VRAM in use`}>
            {(vram.used / 2 ** 30).toFixed(1)}/{(vram.total / 2 ** 30).toFixed(0)} GB
          </span>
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
        {actions}
        <MoreMenu onPreferences={onPreferences} />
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
