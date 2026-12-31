/**
 * RefMods library discovery, thumbnail URLs, and AI-Toolkit Dataset / Photo -> RefMod creation.
 * Works cleanly with ComfyUI-Studio's /studio/refmods* routes AND gracefully falls back to
 * ComfyUI-MiniMaxH3Mod's /refmods/library + /object_info before ComfyUI restarts.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { buildRefModCreatePrompt } from '@/lib/pipelines';
import { DEFAULT_MODELS } from '@/lib/presets';
import { browserStorage, useRuntime, useStudio } from '@/store/studio';
import type { ImageRef } from '@/types/comfy';
import { comboOptions, comfy } from './comfyClient';
import { enqueueTextJob, loadObjectInfo } from './generation';

export interface RefModLibraryItem {
  name: string;
  kind: 'image' | 'video' | 'audio' | 'bundle';
  tokens: number;
  frames: number;
  shape: [number, number, number] | null;
  mode: string;
  pool: string;
  concept: string;
  description: string;
  hasThumb: boolean;
  mtime: number;
}

export interface DatasetEntry {
  name: string;
  imageCount: number;
  built: boolean;
  hasThumb: boolean;
}

export interface RefModBuildProgress {
  current: string;
  done: number;
  total: number;
}

interface RefModLibraryState {
  refmods: RefModLibraryItem[];
  datasets: DatasetEntry[];
  datasetsDir: string;
  datasetsExists: boolean;
  /** False when ComfyUI hasn't been restarted yet to load the new /studio/refmods backend routes. */
  studioRoutesAvailable: boolean;
  loading: boolean;
  error: string;
  /** Creation recipe defaults matching the existing 98 character RefMods (24 photos @ 448px Full Reference). */
  createMaxItems: number;
  createResolution: number;
  createMode: 'Full Reference' | 'Compressed Reference';
  createConcept: 'identity' | 'pose_motion' | 'clothing' | 'background' | 'style' | 'generic';
  createMaxTokens: number;
  favorites: string[];
  recentUsed: Record<string, number>;
  /** Cache-busting epoch per RefMod name after updating its cover image. */
  coverEpoch: Record<string, number>;
  building: RefModBuildProgress | null;
  set: (patch: Partial<RefModLibraryState>) => void;
}

export const DEFAULT_DATASETS_DIR = 'G:\\AI-Toolkit\\datasets';

export const useRefModLibrary = create<RefModLibraryState>()(
  persist(
    (set) => ({
      refmods: [],
      datasets: [],
      datasetsDir: DEFAULT_DATASETS_DIR,
      datasetsExists: false,
      studioRoutesAvailable: true,
      loading: false,
      error: '',
      createMaxItems: 24,
      createResolution: 448,
      createMode: 'Full Reference',
      createConcept: 'identity',
      createMaxTokens: 0,
      favorites: [],
      recentUsed: {},
      coverEpoch: {},
      building: null,
      set: (patch) => set(patch),
    }),
    {
      name: 'comfy-studio-refmods',
      storage: browserStorage,
      partialize: (s) => ({
        datasetsDir: s.datasetsDir,
        createMaxItems: s.createMaxItems,
        createResolution: s.createResolution,
        createMode: s.createMode,
        createConcept: s.createConcept,
        createMaxTokens: s.createMaxTokens,
        favorites: s.favorites,
        recentUsed: s.recentUsed,
      }),
    },
  ),
);

export function toggleFavoriteRefMod(name: string): void {
  useRefModLibrary.setState((s) => {
    const has = s.favorites.includes(name);
    return { favorites: has ? s.favorites.filter((x) => x !== name) : [...s.favorites, name] };
  });
}

export function markRefModUsed(name: string): void {
  useRefModLibrary.setState((s) => ({
    recentUsed: { ...s.recentUsed, [name]: Date.now() },
  }));
}

export async function setRefModCoverFromImage(name: string, image: ImageRef): Promise<boolean> {
  const rt = useRuntime.getState();
  try {
    const res = await fetch(comfy.url('/studio/refmod/cover'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, image }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || !data.ok) {
      throw new Error(data.error || `Could not save cover (HTTP ${res.status}). Restart ComfyUI to load new /studio routes.`);
    }
    useRefModLibrary.setState((s) => ({
      coverEpoch: { ...s.coverEpoch, [name]: Date.now() },
      refmods: s.refmods.map((r) => (r.name === name ? { ...r, hasThumb: true } : r)),
    }));
    const label = name.split('/').pop() ?? name;
    rt.notify('info', `Saved canvas image as cover for "${label}"`);
    return true;
  } catch (e) {
    rt.notify('error', (e as Error).message);
    return false;
  }
}

export function refModThumbUrl(name: string, source: 'refmod' | 'dataset', datasetsDir?: string, size = 280, rev?: number): string {
  const q = new URLSearchParams({ name, source, size: String(size) });
  if (datasetsDir) q.set('datasets_dir', datasetsDir);
  if (rev) q.set('t', String(rev));
  return comfy.url(`/studio/refmod/thumb?${q}`);
}

/** Refresh both the saved RefMods library and the AI-Toolkit datasets folder listing. */
export async function refreshRefModLibrary(datasetsDirOverride?: string): Promise<void> {
  const st = useRefModLibrary.getState();
  const dsDir = (datasetsDirOverride ?? st.datasetsDir ?? DEFAULT_DATASETS_DIR).trim();
  useRefModLibrary.setState({ loading: true, error: '' });

  // 1. Try ComfyUI-Studio's rich /studio/refmods route (includes thumbnails + AI-Toolkit dataset scan)
  try {
    const q = dsDir ? `?datasets_dir=${encodeURIComponent(dsDir)}` : '';
    const res = await fetch(comfy.url(`/studio/refmods${q}`));
    if (res.ok) {
      const data = (await res.json()) as {
        refmods?: RefModLibraryItem[];
        datasets?: DatasetEntry[];
        datasetsDir?: string;
        datasetsExists?: boolean;
      };
      useRefModLibrary.setState({
        refmods: data.refmods ?? [],
        datasets: data.datasets ?? [],
        datasetsDir: data.datasetsDir ?? dsDir,
        datasetsExists: Boolean(data.datasetsExists),
        studioRoutesAvailable: true,
        loading: false,
        error: '',
      });
      return;
    }
  } catch {
    // fall through to /refmods/library fallback
  }

  // 2. Fallback: ComfyUI-MiniMaxH3Mod's /refmods/library (available without restarting ComfyUI)
  try {
    const res = await fetch(comfy.url('/refmods/library'));
    if (res.ok) {
      const list = (await res.json()) as Array<{
        name: string;
        kind?: string;
        tokens?: number | null;
        shape?: [number, number, number] | null;
        concept?: string;
        description?: string;
      }>;
      const refmods: RefModLibraryItem[] = list.map((x) => ({
        name: x.name,
        kind: (x.kind === 'image' || x.kind === 'video' || x.kind === 'audio' || x.kind === 'bundle' ? x.kind : 'video'),
        tokens: x.tokens ?? 0,
        frames: x.shape?.[0] ?? 0,
        shape: x.shape ?? null,
        mode: '',
        pool: '',
        concept: x.concept ?? 'generic',
        description: x.description ?? '',
        hasThumb: false,
        mtime: 0,
      }));
      useRefModLibrary.setState({
        refmods,
        datasets: [],
        datasetsExists: false,
        studioRoutesAvailable: false,
        loading: false,
        error: '',
      });
      return;
    }
  } catch {
    // fall through to object_info combo list
  }

  // 3. Final fallback: /object_info MiniMaxH3RefModsLoader dropdown names
  const info = useRuntime.getState().objectInfo;
  const names = comboOptions(info, 'MiniMaxH3RefModsLoader', 'mod_1').filter((x) => x && x !== '(none)');
  useRefModLibrary.setState({
    refmods: names.map((name) => ({
      name,
      kind: 'video',
      tokens: 0,
      frames: 0,
      shape: null,
      mode: '',
      pool: '',
      concept: 'identity',
      description: '',
      hasThumb: false,
      mtime: 0,
    })),
    datasets: [],
    datasetsExists: false,
    studioRoutesAvailable: false,
    loading: false,
    error: names.length ? '' : 'ComfyUI-MiniMaxH3Mod not detected on server.',
  });
}

function runRefModJob(graph: ReturnType<typeof buildRefModCreatePrompt>): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    void enqueueTextJob(graph, 'refmod', {
      onFinish: (status, info) => {
        if (status === 'done') resolve(info.text ?? '');
        else reject(new Error(info.error || (status === 'interrupted' ? 'Interrupted' : 'RefMod extraction failed')));
      },
    }).catch(reject);
  });
}

async function stageDatasetOnServer(payload: {
  name: string;
  dataset?: string;
  datasetsDir?: string;
  uploadedFiles?: ImageRef[];
  maxItems: number;
}): Promise<{ name: string; stageDir: string; count: number }> {
  const res = await fetch(comfy.url('/studio/refmod/stage-dataset'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  let data: { name?: string; stageDir?: string; count?: number; error?: string } = {};
  try {
    data = (await res.json()) as typeof data;
  } catch {
    // non-JSON
  }
  if (!res.ok || !data.stageDir) {
    throw new Error(data.error || `Could not stage dataset (HTTP ${res.status}). Restart ComfyUI to load the new /studio/refmods routes.`);
  }
  return { name: data.name || payload.name, stageDir: data.stageDir, count: data.count ?? 0 };
}

/** Build one or more RefMods sequentially from AI-Toolkit dataset folders. */
export async function buildRefModsFromDatasets(datasetNames: string[]): Promise<number> {
  const clean = datasetNames.map((n) => n.trim()).filter(Boolean);
  if (!clean.length) return 0;

  const rt = useRuntime.getState();
  const lib = useRefModLibrary.getState();
  const videoVae = useStudio.getState().h3.videoVae || DEFAULT_MODELS.h3.videoVae;

  useRefModLibrary.setState({ building: { current: clean[0], done: 0, total: clean.length } });
  let succeeded = 0;
  const failed: string[] = [];

  for (const [idx, dataset] of clean.entries()) {
    useRefModLibrary.setState({ building: { current: dataset, done: idx, total: clean.length } });
    try {
      const staged = await stageDatasetOnServer({
        name: dataset,
        dataset,
        datasetsDir: lib.datasetsDir,
        maxItems: lib.createMaxItems,
      });
      const graph = buildRefModCreatePrompt({
        name: staged.name,
        stageDir: staged.stageDir,
        videoVae,
        mode: lib.createMode,
        conceptType: lib.createConcept,
        refResolution: lib.createResolution,
        maxItems: lib.createMaxItems,
        maxTokens: lib.createMaxTokens,
        description: `RefMod dataset ${staged.name}`,
      });
      await runRefModJob(graph);
      succeeded++;
      // Refresh immediately after each build so the user sees it flip to Built right away
      await Promise.all([loadObjectInfo(true), refreshRefModLibrary()]);
    } catch (e) {
      failed.push(`${dataset}: ${(e as Error).message}`);
    }
    useRefModLibrary.setState({ building: { current: dataset, done: idx + 1, total: clean.length } });
  }

  useRefModLibrary.setState({ building: null });
  if (failed.length) {
    rt.notify('error', `Built ${succeeded}/${clean.length} RefMod${clean.length === 1 ? '' : 's'}. Failed: ${failed[0]}${failed.length > 1 ? ` (+${failed.length - 1})` : ''}`);
  } else {
    rt.notify('info', `Built ${succeeded} RefMod${succeeded === 1 ? '' : 's'} into models/refmods/`);
  }
  return succeeded;
}

/** Build a custom RefMod from dropped/selected local image files. */
export async function buildRefModFromFiles(rawName: string, files: File[], description = ''): Promise<boolean> {
  const name = rawName.trim();
  const images = files.filter((f) => f.type.startsWith('image/'));
  const rt = useRuntime.getState();
  if (!name) {
    rt.notify('error', 'Enter a name for the new RefMod.');
    return false;
  }
  if (!images.length) {
    rt.notify('error', 'Add at least one photo to create a RefMod.');
    return false;
  }

  const lib = useRefModLibrary.getState();
  const videoVae = useStudio.getState().h3.videoVae || DEFAULT_MODELS.h3.videoVae;
  useRefModLibrary.setState({ building: { current: name, done: 0, total: 1 } });

  try {
    const batch = `studio_refmod_uploads/${Date.now()}`;
    const uploaded: ImageRef[] = [];
    for (const f of images.slice(0, Math.max(lib.createMaxItems, 32))) {
      const up = await comfy.uploadImage(f, { subfolder: batch });
      uploaded.push({ filename: up.name, subfolder: up.subfolder, type: 'input' });
    }

    let graph: ReturnType<typeof buildRefModCreatePrompt>;
    if (lib.studioRoutesAvailable) {
      const staged = await stageDatasetOnServer({
        name,
        uploadedFiles: uploaded,
        maxItems: lib.createMaxItems,
      });
      graph = buildRefModCreatePrompt({
        name: staged.name,
        stageDir: staged.stageDir,
        videoVae,
        mode: lib.createMode,
        conceptType: lib.createConcept,
        refResolution: lib.createResolution,
        maxItems: lib.createMaxItems,
        maxTokens: lib.createMaxTokens,
        description: description.trim() || `RefMod dataset ${staged.name}`,
      });
    } else {
      graph = buildRefModCreatePrompt({
        name,
        images: uploaded.slice(0, 16),
        videoVae,
        mode: lib.createMode,
        conceptType: lib.createConcept,
        refResolution: lib.createResolution,
        maxItems: Math.min(16, lib.createMaxItems),
        maxTokens: lib.createMaxTokens,
        description: description.trim() || `RefMod dataset ${name}`,
      });
    }

    await runRefModJob(graph);
    await Promise.all([loadObjectInfo(true), refreshRefModLibrary()]);
    rt.notify('info', `Created RefMod "${name}" in models/refmods/`);
    return true;
  } catch (e) {
    rt.notify('error', (e as Error).message);
    return false;
  } finally {
    useRefModLibrary.setState({ building: null });
  }
}
