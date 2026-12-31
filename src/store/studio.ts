import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type {
  GenerationRequest,
  GenerationResult,
  DenoisePicture,
  Krea2Settings,
  LoraSlot,
  H3ReferenceSlot,
  H3RefModSlot,
  H3Settings,
  ImageRef,
  Img2ImgSettings,
  ObjectInfo,
  ProfileId,
  SamplingParams,
} from '@/types/comfy';
import type { ConnectionState } from '@/services/comfyClient';
import { DEFAULT_MODELS, type Preset } from '@/lib/presets';
import { newId } from '@/lib/browser';
import { dimsForAspect, engineSize, SIZE_STEP } from '@/lib/text';
import type { Stage } from '@/lib/stages';

// ------------------------------------------------------------ persisted studio

/** Krea 2 refine over the H3 render, off by default; denoise and steps from the H3 Image + Krea2 workflows. */
const REFINE = { refine: false, refineDenoise: 0.5, refineSteps: 4, refineScale: 1 };
const H3_KANDINSKY_DEFAULT = {
  kandinskySr: false,
  srModel: DEFAULT_MODELS.kandinsky.srModel,
  srVae: DEFAULT_MODELS.kandinsky.srVae,
  srScale: '2x' as const,
  srCreativity: 6,
  downsizeEnabled: true,
  downsizeMp: 4,
};
const H3_DEFAULT: H3Settings = {
  ...DEFAULT_MODELS.h3,
  ...REFINE,
  ...H3_KANDINSKY_DEFAULT,
  references: [],
  refMods: [],
  refModRetention: 1.0,
  refModBindTags: false,
};

const samplingDefaults: Record<ProfileId, SamplingParams> = {
  krea2: { seed: 0, seedMode: 'random', steps: 8, cfg: 1, shift: 0, sampler: 'er_sde', scheduler: 'simple', width: 1536, height: 2736, batch: 1, kitchenAttention: true },
  h3: { seed: 0, seedMode: 'random', steps: 6, cfg: 1, shift: 0, sampler: 'sa_solver', scheduler: 'sgm_uniform', width: 2048, height: 2048, batch: 1, kitchenAttention: false },
};

export interface StudioState {
  profile: ProfileId;
  positive: string;
  negative: string;
  /** Sampling + LoRAs are kept per profile: LoRAs and step counts don't transfer between architectures. */
  sampling: Record<ProfileId, SamplingParams>;
  loras: Record<ProfileId, LoraSlot[]>;
  krea2: Krea2Settings;
  h3: H3Settings;
  /** Krea 2 image-to-image (top-level, so older saved states pick up the defaults without a migration) */
  img2img: Img2ImgSettings;
  megapixels: number;
  /** Denoise: largest size Krea 2 works at, and whether Kandinsky doubles the result (top-level for the same reason) */
  denoiseMp: number;
  denoiseUpscale: boolean;
  filenamePrefix: string;
  userPresets: Preset[];
  history: GenerationResult[];

  setProfile: (p: ProfileId) => void;
  setPrompt: (which: 'positive' | 'negative', text: string) => void;
  /** `profile` defaults to the selected engine */
  updateSampling: (patch: Partial<SamplingParams>, profile?: ProfileId) => void;
  updateKrea2: (patch: Partial<Krea2Settings>) => void;
  updateH3: (patch: Partial<H3Settings>) => void;
  addH3Reference: (image: ImageRef) => void;
  updateH3Reference: (id: string, patch: Partial<H3ReferenceSlot>) => void;
  toggleH3Reference: (id: string) => void;
  removeH3Reference: (id: string) => void;
  reorderH3References: (from: number, to: number) => void;
  clearH3References: () => void;
  addH3RefMod: (name: string, opts?: { label?: string; kind?: H3RefModSlot['kind']; strength?: number; copies?: number }) => void;
  selectH3RefMod: (name: string, opts?: { label?: string; kind?: H3RefModSlot['kind']; strength?: number; copies?: number }) => void;
  updateH3RefMod: (id: string, patch: Partial<H3RefModSlot>) => void;
  toggleH3RefMod: (id: string) => void;
  removeH3RefMod: (id: string) => void;
  reorderH3RefMods: (from: number, to: number) => void;
  clearH3RefMods: () => void;
  updateImg2Img: (patch: Partial<Img2ImgSettings>) => void;
  setMegapixels: (mp: number) => void;
  updateDenoise: (patch: Partial<Pick<StudioState, 'denoiseMp' | 'denoiseUpscale'>>) => void;
  addLora: (name?: string, target?: ProfileId) => void;
  updateLora: (id: string, patch: Partial<LoraSlot>, target?: ProfileId) => void;
  removeLora: (id: string, target?: ProfileId) => void;
  reorderLoras: (from: number, to: number, target?: ProfileId) => void;
  applyPreset: (p: Preset) => void;
  saveUserPreset: (label: string) => void;
  deleteUserPreset: (id: string) => void;
  addResult: (r: GenerationResult) => void;
  removeResult: (id: string) => void;
  removeResults: (ids: string[]) => void;
  toggleFavorite: (id: string) => void;
  clearHistory: () => void;
  restoreFromResult: (r: GenerationResult) => void;
  resolveModelDefaults: (info: ObjectInfo) => void;
  /** 'denoise': the Denoise tool's run (picked image through Krea 2, whatever engine is selected, no prompt box text) */
  buildRequest: (mode?: 'denoise') => GenerationRequest;
}

const uid = () => newId(8);

const LIBRARY_MAX = 300;
const GRAPHS_MAX = 50;

/** Browser storage holds a few MB: keep the newest images plus every favorite, and full graphs only where they are recent or shown (upscales). */
function trimLibrary(history: GenerationResult[]): GenerationResult[] {
  let others = 0;
  return history
    .filter((h) => h.favorite || ++others <= LIBRARY_MAX)
    .map((h, i) => (i < GRAPHS_MAX || !h.apiPrompt || h.badge === 'UPSCALE' || h.badge === 'KANDINSKY-SR' ? h : { ...h, apiPrompt: undefined }));
}

let storageFull = false;
/** localStorage that reports a full disk quota instead of throwing into whatever changed the state. */
export const browserStorage = createJSONStorage<any>(() => ({
  getItem: (key) => localStorage.getItem(key),
  removeItem: (key) => localStorage.removeItem(key),
  setItem: (key, value) => {
    try {
      localStorage.setItem(key, value);
      storageFull = false;
    } catch {
      if (storageFull) return;
      storageFull = true;
      // later: the first save can run while this module is still loading
      queueMicrotask(() => useRuntime.getState().notify('error', 'Browser storage is full, so changes are no longer saved. Remove some images from the library (their files stay in the output folder).'));
    }
  },
}));

export const useStudio = create<StudioState>()(
  persist(
    (set, get) => ({
      profile: 'krea2',
      positive: '',
      negative: 'blurry, low quality, watermark, text artifacts, deformed hands',
      sampling: samplingDefaults,
      loras: { krea2: [], h3: [] },
      krea2: {
        variant: 'turbo',
        unet: DEFAULT_MODELS.krea2.unet,
        textEncoder: DEFAULT_MODELS.krea2.textEncoder,
        vae: DEFAULT_MODELS.krea2.vae,
        turboLora: '',
        turboLoraStrength: 1,
        stylePreset: null,
      },
      h3: H3_DEFAULT,
      img2img: { enabled: false, image: null, denoise: 0.5, autoCaption: true, caption: '' },
      // 4 MP default (user's choice, 2026-11-25); H3 is tuned for it too
      megapixels: 4,
      denoiseMp: 4,
      denoiseUpscale: false,
      filenamePrefix: 'studio',
      userPresets: [],
      history: [],

      setProfile: (profile) => set({ profile }),
      setPrompt: (which, text) => set({ [which]: text } as Pick<StudioState, 'positive'>),
      updateSampling: (patch, profile) => set((s) => { const p = profile ?? s.profile; return { sampling: { ...s.sampling, [p]: engineSize(p, { ...s.sampling[p], ...patch }) } }; }),
      updateKrea2: (patch) => set((s) => ({ krea2: { ...s.krea2, ...patch } })),
      updateH3: (patch) => set((s) => ({ h3: { ...s.h3, ...patch } })),
      addH3Reference: (image) =>
        set((s) => ({
          h3: {
            ...s.h3,
            references: [...(s.h3.references ?? []), { id: uid(), image, enabled: true }],
          },
        })),
      updateH3Reference: (id, patch) =>
        set((s) => ({
          h3: {
            ...s.h3,
            references: (s.h3.references ?? []).map((ref) => (ref.id === id ? { ...ref, ...patch } : ref)),
          },
        })),
      toggleH3Reference: (id) =>
        set((s) => ({
          h3: {
            ...s.h3,
            references: (s.h3.references ?? []).map((ref) => (ref.id === id ? { ...ref, enabled: !ref.enabled } : ref)),
          },
        })),
      removeH3Reference: (id) =>
        set((s) => ({
          h3: {
            ...s.h3,
            references: (s.h3.references ?? []).filter((ref) => ref.id !== id),
          },
        })),
      reorderH3References: (from, to) =>
        set((s) => {
          const list = [...(s.h3.references ?? [])];
          const [moved] = list.splice(from, 1);
          if (!moved) return {};
          list.splice(to, 0, moved);
          return { h3: { ...s.h3, references: list } };
        }),
      clearH3References: () => set((s) => ({ h3: { ...s.h3, references: [] } })),
      addH3RefMod: (name, opts) =>
        set((s) => {
          const clean = name.trim();
          if (!clean) return {};
          const existing = s.h3.refMods ?? [];
          if (existing.length >= 8) return {};
          const display = clean.split('/').pop() ?? clean;
          return {
            h3: {
              ...s.h3,
              refMods: [
                ...existing,
                {
                  id: uid(),
                  name: clean,
                  enabled: true,
                  strength: opts?.strength ?? 1.0,
                  copies: opts?.copies ?? 1,
                  label: opts?.label ?? display,
                  kind: opts?.kind ?? 'video',
                },
              ],
            },
          };
        }),
      selectH3RefMod: (name, opts) =>
        set((s) => {
          const clean = name.trim();
          if (!clean) return {};
          const existing = s.h3.refMods ?? [];
          if (existing.length === 1 && existing[0].name === clean) {
            return { h3: { ...s.h3, refMods: [] } };
          }
          const prev = existing.find((m) => m.name === clean);
          const display = clean.split('/').pop() ?? clean;
          const slot: H3RefModSlot = prev
            ? { ...prev, enabled: true, kind: opts?.kind ?? prev.kind }
            : {
                id: uid(),
                name: clean,
                enabled: true,
                strength: opts?.strength ?? 1.0,
                copies: opts?.copies ?? 1,
                label: opts?.label ?? display,
                kind: opts?.kind ?? 'video',
              };
          return { h3: { ...s.h3, refMods: [slot] } };
        }),
      updateH3RefMod: (id, patch) =>
        set((s) => ({
          h3: {
            ...s.h3,
            refMods: (s.h3.refMods ?? []).map((m) => (m.id === id ? { ...m, ...patch } : m)),
          },
        })),
      toggleH3RefMod: (id) =>
        set((s) => ({
          h3: {
            ...s.h3,
            refMods: (s.h3.refMods ?? []).map((m) => (m.id === id ? { ...m, enabled: !m.enabled } : m)),
          },
        })),
      removeH3RefMod: (id) =>
        set((s) => ({
          h3: {
            ...s.h3,
            refMods: (s.h3.refMods ?? []).filter((m) => m.id !== id),
          },
        })),
      reorderH3RefMods: (from, to) =>
        set((s) => {
          const list = [...(s.h3.refMods ?? [])];
          const [moved] = list.splice(from, 1);
          if (!moved) return {};
          list.splice(to, 0, moved);
          return { h3: { ...s.h3, refMods: list } };
        }),
      clearH3RefMods: () => set((s) => ({ h3: { ...s.h3, refMods: [] } })),
      updateImg2Img: (patch) => set((s) => ({ img2img: { ...s.img2img, ...patch } })),
      setMegapixels: (megapixels) => set({ megapixels }),
      updateDenoise: (patch) => set(patch),

      // `target` = which engine's list (default: the current engine); the Krea 2 refine panel edits 'krea2'
      addLora: (name = '', target) =>
        set((s) => {
          const t = target ?? s.profile;
          return { loras: { ...s.loras, [t]: [...s.loras[t], { id: uid(), name, strengthModel: 1, strengthClip: 0, enabled: true }] } };
        }),
      updateLora: (id, patch, target) =>
        set((s) => {
          const t = target ?? s.profile;
          return { loras: { ...s.loras, [t]: s.loras[t].map((l) => (l.id === id ? { ...l, ...patch } : l)) } };
        }),
      removeLora: (id, target) =>
        set((s) => {
          const t = target ?? s.profile;
          return { loras: { ...s.loras, [t]: s.loras[t].filter((l) => l.id !== id) } };
        }),
      reorderLoras: (from, to, target) =>
        set((s) => {
          const t = target ?? s.profile;
          const list = [...s.loras[t]];
          const [moved] = list.splice(from, 1);
          list.splice(to, 0, moved);
          return { loras: { ...s.loras, [t]: list } };
        }),

      applyPreset: (p) =>
        set((s) => {
          const cur = { ...s.sampling[p.profile], ...p.sampling };
          // a preset's size keeps the engine's current aspect ratio
          const size = p.megapixels ? dimsForAspect(cur.width, cur.height, p.megapixels, SIZE_STEP[p.profile]) : {};
          return {
          profile: p.profile,
          ...(p.megapixels ? { megapixels: p.megapixels } : {}),
          sampling: { ...s.sampling, [p.profile]: { ...cur, ...size } },
          krea2: { ...s.krea2, ...p.krea2 },
          h3: { ...s.h3, ...p.h3 },
          };
        }),
      saveUserPreset: (label) =>
        set((s) => {
          const { seed: _seed, seedMode: _mode, width: _w, height: _h, batch: _b, ...sampling } = s.sampling[s.profile];
          const { references: _refs, refMods: _mods, ...h3WithoutRefs } = s.h3;
          const preset: Preset = {
            id: `user-${uid()}`,
            profile: s.profile,
            label,
            description: 'Saved from the studio',
            sampling,
            krea2: s.profile === 'krea2' ? { ...s.krea2 } : undefined,
            h3: s.profile === 'h3' ? h3WithoutRefs : undefined,
          };
          return { userPresets: [...s.userPresets, preset] };
        }),
      deleteUserPreset: (id) => set((s) => ({ userPresets: s.userPresets.filter((p) => p.id !== id) })),

      addResult: (r) => set((s) => ({ history: trimLibrary([r, ...s.history]) })),
      removeResult: (id) => set((s) => ({ history: s.history.filter((h) => h.id !== id) })),
      removeResults: (ids) => set((s) => ({ history: s.history.filter((h) => !ids.includes(h.id)) })),
      toggleFavorite: (id) => set((s) => ({ history: s.history.map((h) => (h.id === id ? { ...h, favorite: !h.favorite } : h)) })),
      clearHistory: () => set({ history: [] }),
      restoreFromResult: (r) =>
        set((s) => {
          const i2i = r.request.img2img;
          // made without a typed prompt (Denoise): show the picture's caption as the prompt, and load the source image into Denoise without hijacking Generate
          const captionOnly = !r.request.positive.trim() && i2i?.caption;
          if (i2i?.image) {
            queueMicrotask(() =>
              useRuntime.getState().set({
                denoiseList: [{ image: i2i.image!, prompt: i2i.caption || '' }],
                denoiseManual: true,
                denoiseSent: 0,
              }),
            );
          }
          return r.request.profile in s.sampling
            ? {
                profile: r.request.profile,
                positive: captionOnly || r.request.positive,
                negative: r.request.negative,
                sampling: { ...s.sampling, [r.request.profile]: engineSize(r.request.profile, { ...r.request.sampling, seedMode: 'fixed' }) },
                loras: {
                  ...s.loras,
                  [r.request.profile]: r.request.loras,
                  ...(r.request.refineLoras ? { krea2: r.request.refineLoras } : {}),
                },
                // merged: entries made before an engine (or a field) existed don't carry its settings
                krea2: { ...s.krea2, ...r.request.krea2 },
                h3: {
                  ...s.h3,
                  ...r.request.h3,
                  references: r.request.h3?.references ?? [],
                  refMods: r.request.h3?.refMods ?? [],
                },
                ...(r.request.profile === 'krea2'
                  ? { img2img: i2i ? { ...i2i, enabled: false, autoCaption: true } : { ...s.img2img, enabled: false, autoCaption: true } }
                  : {}),
              }
            : {};
        }),

      resolveModelDefaults: (info) =>
        set((s) => {
          const opts = (cls: string, input: string): string[] => {
            const spec = info[cls]?.input.required?.[input];
            if (!spec) return [];
            return (Array.isArray(spec[0]) ? spec[0] : ((spec[1] as any)?.options ?? [])) as string[];
          };
          const unets = opts('UNETLoader', 'unet_name');
          const clips = opts('CLIPLoader', 'clip_name');
          const vaes = opts('VAELoader', 'vae_name');
          const srModels = opts('KandinskyImageSRLoader', 'model');
          const pick = (cur: string, list: string[], prefer: (x: string) => boolean) => (list.includes(cur) ? cur : (list.find(prefer) ?? cur));
          return {
            krea2: {
              ...s.krea2,
              unet: pick(s.krea2.unet, unets, (x) => /^krea2[\\/]/i.test(x)),
              textEncoder: pick(s.krea2.textEncoder, clips, (x) => /qwen3vl_4b/i.test(x)),
              vae: pick(s.krea2.vae, vaes, (x) => /krea2|qwen_image_vae|wan_2\.1/i.test(x)),
            },
            h3: {
              ...s.h3,
              unet: pick(s.h3.unet, unets, (x) => /^h3[\\/].*image/i.test(x)),
              textEncoder: pick(s.h3.textEncoder, clips, (x) => /qwen3vl_32b_minimax_h3/i.test(x)),
              vae: pick(s.h3.vae, vaes, (x) => /h3.?image.*vae/i.test(x)),
              videoVae: pick(s.h3.videoVae ?? DEFAULT_MODELS.h3.videoVae, vaes, (x) => /minimax_h3_video_vae/i.test(x)),
              srModel: pick(s.h3.srModel ?? H3_KANDINSKY_DEFAULT.srModel, srModels, (x) => /int8_convrot|kandinsky_image_sr/i.test(x)),
              srVae: pick(s.h3.srVae ?? H3_KANDINSKY_DEFAULT.srVae, vaes, (x) => /^ae\.safetensors$/i.test(x)),
            },
          };
        }),

      buildRequest: (mode) => {
        const s = get();
        const denoise = mode === 'denoise';
        const profile = denoise ? 'krea2' : s.profile;
        return structuredClone({
          profile,
          positive: denoise ? '' : s.positive,
          negative: s.negative,
          sampling: s.sampling[profile],
          loras: s.loras[profile],
          krea2: s.krea2,
          h3: s.h3,
          img2img: denoise && s.img2img.image ? { ...s.img2img, autoCaption: true } : undefined,
          refineLoras: !denoise && s.profile === 'h3' && s.h3.refine ? s.loras.krea2 : undefined,
          filenamePrefix: s.filenamePrefix,
        });
      },
    }),
    {
      name: 'comfy-studio',
      // v7 dropped MOSS/Standard, v9 added Kandinsky SR on H3, v10 removed Realism Pro, v11 added H3 multi-reference, v12 made H3 sizes real, v13 forces Denoise auto-caption & stops hidden Generate img2img hijacking, v14 added H3 RefMods
      version: 14,
      migrate: (persisted, from) => {
        const p = persisted as Record<string, any>;
        // v6: 4 MP became the default target size; the old Krea 2 default size moves up with it
        if (from < 6) {
          p.megapixels = 4;
          const k = p.sampling?.krea2;
          if (k && k.width === 1088 && k.height === 1920) Object.assign(k, { width: 1536, height: 2736 });
        }
        // v5: with refine on, H3 / MOSS LoRAs used to feed the Krea 2 stage; now the Krea 2 list does,
        // and H3 / MOSS keep their own. Move a refine-time list over so the same LoRAs stay on Krea 2.
        if (from >= 3 && from < 5) {
          for (const e of ['h3', 'moss'] as const) {
            if (p[e]?.refine && p.loras?.[e]?.length) {
              p.loras.krea2 = [...(p.loras.krea2 ?? []), ...p.loras[e]];
              p.loras[e] = [];
            }
          }
        }
        if (from < 4) {
          p.sampling = { ...samplingDefaults, ...p.sampling };
          p.loras = { krea2: [], h3: [], ...p.loras };
          p.h3 = { ...H3_DEFAULT, ...p.h3 };
        }
        // v7: only Krea 2 and H3 are left; library entries from the old engines stay (they just can't be reused)
        if (from < 7) {
          const gone = ['moss', 'standard'];
          for (const e of gone) {
            delete p[e];
            delete p.sampling?.[e];
            delete p.loras?.[e];
          }
          if (gone.includes(p.profile)) p.profile = 'krea2';
          p.userPresets = (p.userPresets ?? []).filter((u: Preset) => !gone.includes(u.profile));
        }
        // v9: optional Kandinsky ImageSR 2.0 pass on H3 / H3->Krea2
        if (from < 9) {
          p.h3 = { ...H3_DEFAULT, ...p.h3 };
        }
        // v10: Realism Pro removed; keep Krea 2 and H3 Image (with Kandinsky SR 2.0)
        if (from < 10) {
          delete p.realism;
          delete p.sampling?.realism;
          delete p.loras?.realism;
          if (p.profile === 'realism') p.profile = 'h3';
          p.userPresets = (p.userPresets ?? []).filter((u: Preset) => (u.profile as string) !== 'realism');
        }
        // v11: H3 multi-reference image slots (<Picture 1>, <Picture 2>, ...)
        if (from < 11) {
          p.h3 = { ...H3_DEFAULT, ...p.h3, references: Array.isArray(p.h3?.references) ? p.h3.references : [] };
        }
        if (from < 12) {
          if (p.sampling?.h3?.width) p.sampling.h3 = engineSize('h3', p.sampling.h3);
          p.history = trimLibrary(p.history ?? []);
        }
        if (from < 13) {
          if (p.img2img) p.img2img = { ...p.img2img, enabled: false, autoCaption: true };
        }
        if (from < 14) {
          p.h3 = {
            ...H3_DEFAULT,
            ...p.h3,
            refMods: Array.isArray(p.h3?.refMods) ? p.h3.refMods : [],
            refModRetention: typeof p.h3?.refModRetention === 'number' ? p.h3.refModRetention : 1.0,
            refModBindTags: Boolean(p.h3?.refModBindTags),
            videoVae: p.h3?.videoVae || DEFAULT_MODELS.h3.videoVae,
          };
        }
        return p as StudioState;
      },
      storage: browserStorage,
    },
  ),
);

// --------------------------------------------------------- ephemeral runtime

export interface JobState {
  promptId: string;
  status: 'queued' | 'running' | 'done' | 'error' | 'interrupted';
  queuedAt: number;
  startedAt?: number;
  node?: string;
  nodeClass?: string;
  nodeTitle?: string;
  value: number;
  max: number;
  /** ms per step, smoothed (EMA) */
  stepMs?: number;
  lastStepAt?: number;
  error?: string;
  kind: 'generate' | 'upscale' | 'interrogate' | 'modify' | 'expand' | 'refmod';
  /** Engine / pipeline badge (e.g. K2-TURBO, H3-REF-SR, K2-I2I, KANDINSKY-SR) for instant visual identity while running. */
  badge?: string;
  profile?: ProfileId;
  /** Short snippet of the prompt or task label for the Queue Inspector popover. */
  promptPreview?: string;
  /** every step ComfyUI ran so far, for the detailed progress panel */
  stages?: Stage[];
  /** steps ComfyUI reused from the previous run (models already loaded, same prompt...) */
  cached?: number;
}

export interface RuntimeState {
  connection: ConnectionState;
  objectInfo: ObjectInfo | null;
  objectInfoError: string | null;
  queueRemaining: number;
  jobs: Record<string, JobState>;
  activePromptId: string | null;
  previewUrl: string | null;
  selectedId: string | null;
  /** Active image index inside a multi-image batch result (`result.images[selectedImageIdx]`). */
  selectedImageIdx: number;
  compareId: string | null;
  /** Keep current canvas zoom & pan offset when stepping through history images. */
  lockZoom: boolean;
  /** canvas follows the live render; false once the user picks an image, true again on Generate */
  followLive: boolean;
  toast: { kind: 'info' | 'error'; text: string; at: number } | null;
  /** uploads to the Denoise tool still to come */
  denoiseAdding: number;
  /** the pictures in the Denoise tool, whether the user explicitly chose/uploaded a list, how many of a started run are handled so far, and how many the finished run sent */
  denoiseList: DenoisePicture[];
  denoiseManual: boolean;
  denoiseCleared: boolean;
  denoiseProgress: { done: number; total: number } | null;
  denoiseSent: number;
  /** add to the list (marks list as manual); pass `replace: true` to replace the list cleanly */
  addToDenoise: (pictures: DenoisePicture[], opts?: { replace?: boolean; manual?: boolean }) => void;
  updateDenoisePrompt: (imageKey: string, prompt: string) => void;
  /** the Library is in Select mode */
  librarySelect: boolean;
  set: (patch: Partial<RuntimeState>) => void;
  patchJob: (promptId: string, patch: Partial<JobState>) => void;
  notify: (kind: 'info' | 'error', text: string) => void;
}

export const useRuntime = create<RuntimeState>()((set) => ({
  connection: 'closed',
  objectInfo: null,
  objectInfoError: null,
  queueRemaining: 0,
  jobs: {},
  activePromptId: null,
  previewUrl: null,
  selectedId: null,
  selectedImageIdx: 0,
  compareId: null,
  lockZoom: false,
  followLive: true,
  toast: null,
  denoiseAdding: 0,
  denoiseList: [],
  denoiseManual: false,
  denoiseCleared: false,
  denoiseProgress: null,
  denoiseSent: 0,
  addToDenoise: (pictures, opts) =>
    set((s) => {
      const base = opts?.replace || s.denoiseSent > 0 ? [] : s.denoiseList;
      return {
        denoiseSent: 0,
        denoiseCleared: false,
        denoiseManual: opts?.manual ?? true,
        denoiseList: [...new Map([...base, ...pictures].map((p) => [`${p.image.type}/${p.image.subfolder}/${p.image.filename}`, p])).values()],
      };
    }),
  updateDenoisePrompt: (imageKey, prompt) =>
    set((s) => ({
      denoiseList: s.denoiseList.map((p) => (`${p.image.type}/${p.image.subfolder}/${p.image.filename}` === imageKey ? { ...p, prompt } : p)),
    })),
  librarySelect: false,
  set: (patch) =>
    set((s) => ({
      ...patch,
      ...(patch.selectedId !== undefined && patch.selectedId !== s.selectedId && patch.selectedImageIdx === undefined
        ? { selectedImageIdx: 0 }
        : {}),
    })),
  patchJob: (promptId, patch) =>
    set((s) => {
      const cur = s.jobs[promptId];
      if (!cur) return {};
      return { jobs: { ...s.jobs, [promptId]: { ...cur, ...patch } } };
    }),
  notify: (kind, text) => set({ toast: { kind, text, at: Date.now() } }),
}));

const promptSyncListeners = new Set<(prompt: string) => void>();
export const onHistoryPromptSync = (fn: (prompt: string) => void) => {
  promptSyncListeners.add(fn);
  return () => {
    promptSyncListeners.delete(fn);
  };
};

/** Best available prompt text for a history entry (positive prompt, or Denoise's visual caption). */
export const resultPrompt = (r: GenerationResult): string =>
  r.request.positive.trim() || r.request.img2img?.caption?.trim() || '';

/**
 * Library/canvas entries for the Denoise tool: always start with `prompt: ''` so every image
 * is visually captioned first by the VLM captioner (cached) instead of reusing old prompts or H3 <Picture N> tags.
 */
export const denoisePictures = (results: GenerationResult[]): DenoisePicture[] =>
  results.flatMap((r) => r.images.map((image) => ({ image, prompt: '' })));

/**
 * Explicit user selection of a history image (history strip click, arrow-key step, or Library open):
 * focuses the image on the canvas and updates the Composer positive prompt (plus Expand's seed) without touching engine/LoRA/sampling settings.
 */
export function selectHistoryResult(r: GenerationResult): void {
  useRuntime.getState().set({ selectedId: r.id, followLive: false });
  const prompt = resultPrompt(r);
  if (prompt) {
    useStudio.getState().setPrompt('positive', prompt);
    promptSyncListeners.forEach((fn) => fn(prompt));
  }
}
