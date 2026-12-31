import { describe, expect, it, vi } from 'vitest';
import {
  activeH3RefMods,
  buildPrompt,
  buildRefModCreatePrompt,
  profileBadge,
  refModTagsFor,
} from '@/lib/pipelines';
import { DEFAULT_MODELS } from '@/lib/presets';
import { detectDenoiseRefModConflict, detectH3RefModRefineConflict } from '@/lib/refmodConflict';
import { describeNode } from '@/lib/stages';
import { validateGraph } from '@/lib/workflowMutator';
import { formatExpandUserPrompt, resolveExpandMode } from '@/services/expand';
import type { H3ReferenceSlot, H3RefModSlot } from '@/types/comfy';

vi.hoisted(() => {
  const m = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => m.set(k, String(v)),
      removeItem: (k: string) => m.delete(k),
    },
  });
});

const { useRuntime, useStudio } = await import('@/store/studio');
const { useRefModInH3 } = await import('@/components/RefModsPanel');
const { guardDenoiseRun, guardH3Generate, useConflictGuard } = await import('@/components/RefModConflict');
const { markRefModUsed, refModThumbUrl, toggleFavoriteRefMod, useRefModLibrary } = await import('@/services/refmods');

const modA: H3RefModSlot = {
  id: 'm1',
  name: 'sylvia',
  enabled: true,
  strength: 0.9,
  copies: 2,
  label: 'Sylvia',
  kind: 'video',
};

const modDisabled: H3RefModSlot = {
  id: 'm2',
  name: 'disabled_char',
  enabled: false,
  strength: 1.0,
  copies: 1,
  label: 'Disabled',
  kind: 'video',
};

const modB: H3RefModSlot = {
  id: 'm3',
  name: 'yena',
  enabled: true,
  strength: 0.8,
  copies: 1,
  label: 'Yena',
  kind: 'video',
};

const modSingleImg: H3RefModSlot = {
  id: 'm4',
  name: 'jacket_ref',
  enabled: true,
  strength: 0.7,
  copies: 1,
  label: 'Leather Jacket',
  kind: 'image',
};

const photoRef: H3ReferenceSlot = {
  id: 'r1',
  image: { filename: 'scene.png', subfolder: 'studio_h3_refs', type: 'input' },
  enabled: true,
  label: 'Cafe',
};

describe('H3 RefMods pipeline, state, creation, and Expand sync', () => {
  it('wires active RefMods via Fast Direct Apply (MiniMaxH3RefModsLoader -> MiniMaxH3RefModApply) with Visual-only isolation', () => {
    useStudio.getState().clearH3References();
    useStudio.getState().clearH3RefMods();
    useStudio.setState((s) => ({
      profile: 'h3',
      positive: 'A sunlit candid portrait at a street cafe',
      loras: { ...s.loras, h3: [] },
      h3: {
        ...s.h3,
        refine: false,
        kandinskySr: true,
        references: [],
        refMods: [modA, modDisabled, modB],
        refModRetention: 0.85,
        refModBindTags: false,
      },
    }));

    const req = useStudio.getState().buildRequest();
    expect(activeH3RefMods(req.h3.refMods).map((m) => m.name)).toEqual(['sylvia', 'yena']);
    expect(profileBadge(req)).toBe('H3-MOD-SR');

    const { prompt, issues } = buildPrompt(req, 777);
    expect(issues).toEqual([]);

    // Loader slots 1..2 populated, 3..8 '(none)', and ALL 8 slots forced Visual-only (audio_strength=0)
    expect(prompt.refmods_loader).toBeDefined();
    expect(prompt.refmods_loader.class_type).toBe('MiniMaxH3RefModsLoader');
    expect(prompt.refmods_loader.inputs.mod_1).toBe('sylvia');
    expect(prompt.refmods_loader.inputs.strength_1).toBe(0.9);
    expect(prompt.refmods_loader.inputs.copies_1).toBe(2);
    expect(prompt.refmods_loader.inputs.mod_2).toBe('yena');
    expect(prompt.refmods_loader.inputs.strength_2).toBe(0.8);
    expect(prompt.refmods_loader.inputs.copies_2).toBe(1);
    expect(prompt.refmods_loader.inputs.mod_3).toBe('(none)');
    for (let i = 1; i <= 8; i++) {
      expect(prompt.refmods_loader.inputs[`components_${i}`]).toBe('Visual');
      expect(prompt.refmods_loader.inputs[`visual_strength_${i}`]).toBe(1.0);
      expect(prompt.refmods_loader.inputs[`audio_strength_${i}`]).toBe(0.0);
    }

    // Apply injects into MiniMaxH3ImageConditioning and feeds KSampler + ConditioningZeroOut
    expect(prompt.refmods_apply).toMatchObject({
      class_type: 'MiniMaxH3RefModApply',
      inputs: {
        conditioning: ['pos', 0],
        mods: ['refmods_loader', 0],
        override: false,
        retention: 0.85,
        curve_direction: 'constant',
        curve_shape: 'linear',
        curve_value: 1.0,
        scramble_seed: -1,
      },
    });
    expect(prompt.refmods_encode).toBeUndefined();
    expect(prompt.refmods_vae).toBeUndefined();
    expect(prompt.sampler.inputs.positive).toEqual(['refmods_apply', 0]);
    expect(prompt.neg.inputs.conditioning).toEqual(['refmods_apply', 0]);
    expect(prompt.pos.inputs.prompt).toBe('A sunlit candid portrait at a street cafe');

    expect(describeNode('refmods_loader', prompt.refmods_loader)).toBe('Loading RefMods (sylvia, yena)');
    expect(describeNode('refmods_apply', prompt.refmods_apply)).toBe('Applying RefMods (retention 0.85)');
  });

  it('switches to MiniMaxH3RefModTextEncode + video VAE when refModBindTags is enabled (with no photo refs)', () => {
    useStudio.setState((s) => ({
      profile: 'h3',
      positive: 'The woman in <Video 1> is <Subject 1>. The woman in <Video 2> is <Subject 2>. The target image shows them laughing.',
      h3: {
        ...s.h3,
        refine: false,
        kandinskySr: false,
        references: [],
        refMods: [modA, modB],
        refModRetention: 0.8,
        refModBindTags: true,
        videoVae: DEFAULT_MODELS.h3.videoVae,
      },
    }));

    const req = useStudio.getState().buildRequest();
    expect(profileBadge(req)).toBe('H3-MOD');

    const { prompt, issues } = buildPrompt(req, 999);
    expect(issues).toEqual([]);

    // Tag-bind bakes retention into loader strength and clamps copies to 1 for 1:1 <Video N> numbering
    expect(prompt.refmods_loader.inputs.strength_1).toBe(0.72); // 0.9 * 0.8
    expect(prompt.refmods_loader.inputs.strength_2).toBe(0.64); // 0.8 * 0.8
    expect(prompt.refmods_loader.inputs.copies_1).toBe(1);
    expect(prompt.refmods_loader.inputs.copies_2).toBe(1);

    expect(prompt.refmods_vae).toMatchObject({
      class_type: 'VAELoader',
      inputs: { vae_name: DEFAULT_MODELS.h3.videoVae },
    });
    expect(prompt.refmods_encode).toMatchObject({
      class_type: 'MiniMaxH3RefModTextEncode',
      inputs: {
        clip: ['clip', 0],
        mods: ['refmods_loader', 0],
        vae: ['refmods_vae', 0],
        prompt: req.positive,
      },
    });
    expect(prompt.refmods_apply).toBeUndefined();
    // MiniMaxH3ImageConditioning still supplies the properly sized H3 image empty latent
    expect(prompt.pos.inputs.prompt).toBe('');
    expect(prompt.latent.inputs.samples).toEqual(['pos', 1]);
    expect(prompt.sampler.inputs.positive).toEqual(['refmods_encode', 0]);
    expect(prompt.neg.inputs.conditioning).toEqual(['refmods_encode', 0]);
    expect(describeNode('refmods_encode', prompt.refmods_encode)).toBe('Encoding prompt with labelled RefMods');
  });

  it('combines photo refs + RefMods cleanly via Direct Apply even if refModBindTags is checked', () => {
    useStudio.setState((s) => ({
      profile: 'h3',
      positive: 'A candid shot in <Picture 1>',
      h3: {
        ...s.h3,
        refine: true,
        kandinskySr: true,
        references: [photoRef],
        refMods: [modA],
        refModRetention: 1.0,
        refModBindTags: true,
      },
    }));

    const req = useStudio.getState().buildRequest();
    expect(profileBadge(req)).toBe('H3-REF-MOD-K2-SR');

    const { prompt, issues } = buildPrompt(req, 555);
    expect(issues).toEqual([]);
    expect(prompt.ref_1.class_type).toBe('LoadImage');
    expect(prompt.refmods_apply?.class_type).toBe('MiniMaxH3RefModApply');
    expect(prompt.refmods_encode).toBeUndefined();
  });

  it('numbers <Video N> and <Picture N> tags accurately for mixed RefMod kinds', () => {
    const tags = refModTagsFor([modA, modDisabled, modSingleImg, modB], 1);
    expect(tags.get('m1')).toBe('<Video 1>');
    expect(tags.get('m2')).toBeUndefined();
    expect(tags.get('m4')).toBe('<Picture 2>'); // offset by 1 photo ref
    expect(tags.get('m3')).toBe('<Video 2>');
  });

  it('completely ignores dormant h3.refMods when Krea 2 is selected', () => {
    useStudio.setState((s) => ({
      profile: 'krea2',
      positive: 'A film portrait on 35mm',
      h3: { ...s.h3, refMods: [modA, modB], refModBindTags: true },
    }));

    const req = useStudio.getState().buildRequest();
    expect(profileBadge(req)).toMatch(/^K2-/);
    const { prompt, issues } = buildPrompt(req, 42);
    expect(issues).toEqual([]);
    expect(Object.values(prompt).some((n) => n.class_type.includes('RefMod'))).toBe(false);
  });

  it('builds valid RefMod creation graphs for both staged AI-Toolkit datasets and uploaded image fallbacks', () => {
    const folderGraph = buildRefModCreatePrompt({
      name: 'kinandaputriii',
      stageDir: 'C:\\ComfyUI-Easy-Install\\ComfyUI\\models\\refmods\\kinandaputriii_refs',
      mode: 'Full Reference',
      conceptType: 'identity',
      refResolution: 448,
      maxItems: 24,
      maxTokens: 0,
    });
    expect(validateGraph(folderGraph)).toEqual([]);
    expect(folderGraph.vae.inputs.vae_name).toBe(DEFAULT_MODELS.h3.videoVae);
    expect(folderGraph.folder).toMatchObject({
      class_type: 'MiniMaxH3RefModFolderLoader',
      inputs: { max_items: 24, max_edge: 1024 },
    });
    expect(folderGraph.extract).toMatchObject({
      class_type: 'MiniMaxH3RefModExtract',
      inputs: {
        vae: ['vae', 0],
        refs_bundle: ['folder', 0],
        name: 'kinandaputriii',
        mode: 'Full Reference',
        concept_type: 'identity',
        ref_resolution: 448,
        identity: 0,
        max_tokens: 0,
        save: true,
      },
    });
    expect(folderGraph.out).toMatchObject({
      class_type: 'PreviewAny',
      inputs: { source: ['extract', 1] },
    });
    expect(describeNode('folder', folderGraph.folder)).toBe('Loading dataset folder (24 max)');
    expect(describeNode('extract', folderGraph.extract)).toBe('Creating RefMod kinandaputriii (448px)');

    const uploadGraph = buildRefModCreatePrompt({
      name: 'custom_char',
      images: [
        { filename: 'p1.jpg', subfolder: 'studio_refmod_uploads/1', type: 'input' },
        { filename: 'p2.jpg', subfolder: 'studio_refmod_uploads/1', type: 'input' },
      ],
      mode: 'Compressed Reference',
      refResolution: 512,
    });
    expect(validateGraph(uploadGraph)).toEqual([]);
    expect(uploadGraph.folder).toBeUndefined();
    expect(uploadGraph.img_1.class_type).toBe('LoadImage');
    expect(uploadGraph.img_2.class_type).toBe('LoadImage');
    expect(uploadGraph.extract.inputs['refs_image.ref_image_0']).toEqual(['img_1', 0]);
    expect(uploadGraph.extract.inputs['refs_image.ref_image_1']).toEqual(['img_2', 0]);
    expect(uploadGraph.extract.inputs.identity).toBe(500);
  });

  it('manages RefMods in the store, excludes them from saved presets, restores them from history, and resolves videoVae', () => {
    const st = useStudio.getState();
    st.clearH3RefMods();
    st.setProfile('h3');
    st.addH3RefMod('sylvia');
    st.addH3RefMod('yena', { strength: 0.75, copies: 2 });
    expect(useStudio.getState().h3.refMods?.map((m) => m.name)).toEqual(['sylvia', 'yena']);

    const firstId = useStudio.getState().h3.refMods![0].id;
    st.updateH3RefMod(firstId, { strength: 0.65, label: 'Sylvia Custom' });
    expect(useStudio.getState().h3.refMods![0]).toMatchObject({ strength: 0.65, label: 'Sylvia Custom' });

    st.reorderH3RefMods(0, 1);
    expect(useStudio.getState().h3.refMods?.map((m) => m.name)).toEqual(['yena', 'sylvia']);

    st.toggleH3RefMod(firstId);
    expect(useStudio.getState().h3.refMods!.find((m) => m.id === firstId)?.enabled).toBe(false);

    // Saved user preset strips personal RefMods
    st.saveUserPreset('My H3 Clean Preset');
    const saved = useStudio.getState().userPresets.at(-1)!;
    expect(saved.h3?.refMods).toBeUndefined();

    // History restore recovers RefMods
    const snap = useStudio.getState().buildRequest();
    st.clearH3RefMods();
    expect(useStudio.getState().h3.refMods).toEqual([]);
    st.restoreFromResult({
      id: 'h-mod-1',
      promptId: 'pm1',
      images: [{ filename: 'out.png', subfolder: '', type: 'output' }],
      profile: 'h3',
      badge: 'H3-MOD',
      createdAt: Date.now(),
      durationMs: 12000,
      request: snap,
      apiPrompt: {},
    });
    expect(useStudio.getState().h3.refMods).toEqual(snap.h3.refMods);

    // Cap at 8 slots
    st.clearH3RefMods();
    for (let i = 1; i <= 10; i++) st.addH3RefMod(`char_${i}`);
    expect(useStudio.getState().h3.refMods).toHaveLength(8);

    // Remove single RefMod
    const dropId = useStudio.getState().h3.refMods![0].id;
    st.removeH3RefMod(dropId);
    expect(useStudio.getState().h3.refMods).toHaveLength(7);

    // resolveModelDefaults picks H3 video VAE
    useStudio.setState((s) => ({ h3: { ...s.h3, videoVae: 'missing.safetensors' } }));
    useStudio.getState().resolveModelDefaults({
      VAELoader: {
        input: {
          required: {
            vae_name: [['ae.safetensors', 'minimax_h3_video_vae_int8_convrot.safetensors']],
          },
        },
      },
    } as never);
    expect(useStudio.getState().h3.videoVae).toBe('minimax_h3_video_vae_int8_convrot.safetensors');
  });

  it('synchronizes Expand mode and prompt instructions across Direct Apply, Bind Tags, and Krea 2', () => {
    // Direct Apply on H3 stays h3-t2i and tells LLM not to invent unbound tags
    expect(resolveExpandMode('auto', 'h3', 0, 2, false)).toBe('h3-t2i');
    const directPrompt = formatExpandUserPrompt('laughing at a night market', 'h3-t2i', [], [modA, modB], false);
    expect(directPrompt).toContain('Do NOT write <Picture N> or <Video N> tags');
    expect(directPrompt).toContain('Sylvia, Yena');

    // Bind Tags on H3 auto-switches to h3-ref and passes exact <Video N> labels
    expect(resolveExpandMode('auto', 'h3', 0, 2, true)).toBe('h3-ref');
    const tagPrompt = formatExpandUserPrompt('two friends laughing at a night market', 'h3-ref', [], [modA, modB], true);
    expect(tagPrompt).toContain('- <Video 1>: Sylvia (RefMod: sylvia)');
    expect(tagPrompt).toContain('- <Video 2>: Yena (RefMod: yena)');

    // Krea 2 always stays krea2 regardless of active RefMods
    expect(resolveExpandMode('auto', 'krea2', 0, 2, true)).toBe('krea2');
    expect(resolveExpandMode('h3-ref', 'krea2', 0, 2, true)).toBe('krea2');
  });

  it('defaults RefMods selection to a single active RefMod while allowing explicit stacking', () => {
    const st = useStudio.getState();
    st.clearH3RefMods();
    st.setProfile('krea2');

    // Picking a RefMod switches to H3 and selects only that 1 RefMod
    useRefModInH3({ name: 'sylvia', kind: 'video' });
    expect(useStudio.getState().profile).toBe('h3');
    expect(useStudio.getState().h3.refMods?.map((m) => m.name)).toEqual(['sylvia']);

    // Picking another RefMod replaces the previous one by default (stays 1 active)
    useRefModInH3({ name: 'yena', kind: 'video' });
    expect(useStudio.getState().h3.refMods?.map((m) => m.name)).toEqual(['yena']);

    // Explicit stack adds a second character alongside the current one
    useRefModInH3({ name: 'sylvia', kind: 'video' }, { stack: true });
    expect(useStudio.getState().h3.refMods?.map((m) => m.name)).toEqual(['yena', 'sylvia']);

    // Clicking an active item with stack=true removes just that one
    useRefModInH3({ name: 'yena', kind: 'video' }, { stack: true });
    expect(useStudio.getState().h3.refMods?.map((m) => m.name)).toEqual(['sylvia']);

    // Clicking the sole active RefMod toggles it off cleanly
    useRefModInH3({ name: 'sylvia', kind: 'video' });
    expect(useStudio.getState().h3.refMods).toEqual([]);
  });

  it('detects RefMod vs Krea 2 refine and Denoise conflicts and honors session-only guard suppression', () => {
    const st = useStudio.getState();
    st.setProfile('h3');
    useStudio.setState((s) => ({
      h3: { ...s.h3, refine: true, refineDenoise: 0.45, refMods: [modA] },
    }));

    expect(detectH3RefModRefineConflict(useStudio.getState())).toMatchObject({
      hasConflict: true,
      modNames: ['Sylvia'],
      refineDenoise: 0.45,
    });
    // Disabled RefMods, Krea 2 profile, or refine off -> no conflict
    expect(
      detectH3RefModRefineConflict({
        profile: 'h3',
        h3: { refine: true, refineDenoise: 0.45, refMods: [modDisabled] },
      }).hasConflict,
    ).toBe(false);
    expect(
      detectH3RefModRefineConflict({
        profile: 'krea2',
        h3: { refine: true, refineDenoise: 0.45, refMods: [modA] },
      }).hasConflict,
    ).toBe(false);
    expect(
      detectH3RefModRefineConflict({
        profile: 'h3',
        h3: { refine: false, refineDenoise: 0.45, refMods: [modA] },
      }).hasConflict,
    ).toBe(false);

    // Pre-generate guard intercepts into modal until suppressed for the session
    useConflictGuard.setState({ suppressH3RefineConfirm: false, suppressDenoiseConfirm: false, pending: null });
    let ran = 0;
    guardH3Generate(() => ran++);
    expect(ran).toBe(0);
    expect(useConflictGuard.getState().pending?.kind).toBe('h3-refine');

    useConflictGuard.setState({ suppressH3RefineConfirm: true, pending: null });
    guardH3Generate(() => ran++);
    expect(ran).toBe(1);
    expect(useConflictGuard.getState().pending).toBeNull();

    // Denoise conflict triggers from RefMod-generated target image OR active RefMod stack
    const modOutImg = { filename: 'sylvia_out.png', subfolder: '', type: 'output' as const };
    const plainImg = { filename: 'plain.png', subfolder: '', type: 'output' as const };
    const reqWithMod = useStudio.getState().buildRequest();
    const fakeHistory = [
      {
        id: 'hist-mod',
        promptId: 'p-mod',
        images: [modOutImg],
        profile: 'h3' as const,
        badge: 'H3-MOD-SR',
        createdAt: Date.now(),
        durationMs: 10000,
        request: reqWithMod,
      },
    ];

    // RefMod target image triggers even if active RefMods were cleared
    const fromImg = detectDenoiseRefModConflict([{ image: modOutImg, prompt: '' }], fakeHistory, []);
    expect(fromImg).toMatchObject({ hasConflict: true, fromTargetImages: true, fromActiveStack: false, modNames: ['Sylvia'] });

    // Active RefMod stack triggers even on a plain/external target image
    const fromStack = detectDenoiseRefModConflict([{ image: plainImg, prompt: '' }], fakeHistory, [modB]);
    expect(fromStack).toMatchObject({ hasConflict: true, fromTargetImages: false, fromActiveStack: true, modNames: ['Yena'] });

    // Neither active RefMods nor RefMod target image -> clean
    expect(detectDenoiseRefModConflict([{ image: plainImg, prompt: '' }], fakeHistory, []).hasConflict).toBe(false);

    // guardDenoiseRun intercepts into denoise modal and respects session suppression
    useStudio.setState({ history: fakeHistory });
    useStudio.getState().clearH3RefMods();
    useConflictGuard.setState({ suppressDenoiseConfirm: false, pending: null });
    let denoiseRan = 0;
    guardDenoiseRun([{ image: modOutImg, prompt: '' }], () => denoiseRan++);
    expect(denoiseRan).toBe(0);
    expect(useConflictGuard.getState().pending?.kind).toBe('denoise');

    useConflictGuard.setState({ suppressDenoiseConfirm: true, pending: null });
    guardDenoiseRun([{ image: modOutImg, prompt: '' }], () => denoiseRan++);
    expect(denoiseRan).toBe(1);
  });

  it('tracks RefMod favorites, recent timestamps, cover cache-busting, and runtime batch index reset', () => {
    useRefModLibrary.setState({ favorites: [], recentUsed: {}, coverEpoch: {} });
    toggleFavoriteRefMod('sylvia');
    expect(useRefModLibrary.getState().favorites).toEqual(['sylvia']);
    toggleFavoriteRefMod('sylvia');
    expect(useRefModLibrary.getState().favorites).toEqual([]);

    markRefModUsed('yena');
    expect(useRefModLibrary.getState().recentUsed.yena).toBeGreaterThan(0);
    expect(refModThumbUrl('yena', 'refmod', undefined, 280, 123456)).toContain('t=123456');

    // Runtime selectedImageIdx resets to 0 whenever selectedId changes, while lockZoom toggles independently
    useRuntime.getState().set({ selectedId: 'a', selectedImageIdx: 2, lockZoom: true });
    expect(useRuntime.getState()).toMatchObject({ selectedId: 'a', selectedImageIdx: 2, lockZoom: true });
    useRuntime.getState().set({ selectedId: 'b' });
    expect(useRuntime.getState()).toMatchObject({ selectedId: 'b', selectedImageIdx: 0, lockZoom: true });
  });
});
