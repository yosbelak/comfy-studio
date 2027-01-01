/**
 * Persistent Word Prompt Replacer store, reusable Rule Presets, Global Auto-Apply hook,
 * and Live ComfyUI Pending Queue batch rewriter.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { newId } from '@/lib/browser';
import {
  applyReplaceRules,
  applyReplaceToGraph,
  compileRule,
  parseBulkRules,
  type ReplacePreset,
  type ReplaceRule,
} from '@/lib/promptReplace';
import { browserStorage, useRuntime } from '@/store/studio';
import type { ApiPrompt } from '@/types/comfy';
import { comfy } from './comfyClient';
import { isStudioPendingJob, requeuePendingStudioJob } from './generation';

export interface PromptReplaceState {
  rules: ReplaceRule[];
  presets: ReplacePreset[];
  /** When true, active rules automatically rewrite every new Generate & .txt Batch prompt. */
  autoApply: boolean;
  /** When autoApply is true, also apply rules to Krea 2 Denoise captions. */
  includeDenoise: boolean;

  set: (patch: Partial<Pick<PromptReplaceState, 'autoApply' | 'includeDenoise'>>) => void;
  addRule: (initial?: Partial<Omit<ReplaceRule, 'id'>>) => void;
  updateRule: (id: string, patch: Partial<Omit<ReplaceRule, 'id'>>) => void;
  toggleRule: (id: string) => void;
  removeRule: (id: string) => void;
  reorderRules: (from: number, to: number) => void;
  clearRules: () => void;
  importBulkRules: (raw: string, mode?: 'append' | 'replace') => number;
  savePreset: (label: string) => void;
  loadPreset: (id: string, mode?: 'replace' | 'append') => void;
  deletePreset: (id: string) => void;
}

const makeRule = (initial?: Partial<Omit<ReplaceRule, 'id'>>): ReplaceRule => ({
  id: newId(8),
  find: initial?.find ?? '',
  replace: initial?.replace ?? '',
  enabled: initial?.enabled ?? true,
  wholeWord: initial?.wholeWord ?? true,
  caseSensitive: initial?.caseSensitive ?? false,
  regex: initial?.regex ?? false,
});

export const usePromptReplace = create<PromptReplaceState>()(
  persist(
    (set, get) => ({
      rules: [],
      presets: [],
      autoApply: false,
      includeDenoise: false,

      set: (patch) => set(patch),
      addRule: (initial) => set((s) => ({ rules: [...s.rules, makeRule(initial)] })),
      updateRule: (id, patch) =>
        set((s) => ({ rules: s.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)) })),
      toggleRule: (id) =>
        set((s) => ({ rules: s.rules.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r)) })),
      removeRule: (id) => set((s) => ({ rules: s.rules.filter((r) => r.id !== id) })),
      reorderRules: (from, to) =>
        set((s) => {
          const list = [...s.rules];
          const [moved] = list.splice(from, 1);
          if (!moved) return {};
          list.splice(to, 0, moved);
          return { rules: list };
        }),
      clearRules: () => set({ rules: [] }),
      importBulkRules: (raw, mode = 'append') => {
        const parsed = parseBulkRules(raw).map((r) => makeRule(r));
        if (!parsed.length) return 0;
        set((s) => ({ rules: mode === 'replace' ? parsed : [...s.rules, ...parsed] }));
        return parsed.length;
      },
      savePreset: (label) => {
        const name = label.trim();
        const valid = get().rules.filter((r) => r.find.trim());
        if (!name || !valid.length) return;
        const preset: ReplacePreset = {
          id: `rp-${newId(8)}`,
          label: name,
          rules: valid.map(({ id: _id, ...rest }) => rest),
        };
        set((s) => ({ presets: [...s.presets, preset] }));
      },
      loadPreset: (id, mode = 'replace') => {
        const p = get().presets.find((x) => x.id === id);
        if (!p) return;
        const hydrated = p.rules.map((r) => makeRule(r));
        set((s) => ({ rules: mode === 'append' ? [...s.rules, ...hydrated] : hydrated }));
      },
      deletePreset: (id) => set((s) => ({ presets: s.presets.filter((p) => p.id !== id) })),
    }),
    {
      name: 'comfy-studio-replace',
      storage: browserStorage,
      partialize: (s) => ({
        rules: s.rules,
        presets: s.presets,
        autoApply: s.autoApply,
        includeDenoise: s.includeDenoise,
      }),
    },
  ),
);

/** Count of enabled, non-empty, syntactically valid rules. */
export function activeReplaceRules(rules: ReplaceRule[]): ReplaceRule[] {
  return rules.filter((r) => r.enabled && !!r.find && !!compileRule(r).re);
}

/**
 * Apply persistent global Find -> Replace rules when `autoApply` is enabled.
 * Denoise captions are only rewritten when `includeDenoise` is also enabled.
 */
export function applyGlobalPromptReplace(text: string, opts?: { isDenoise?: boolean }): string {
  if (!text) return text;
  const st = usePromptReplace.getState();
  if (!st.autoApply) return text;
  if (opts?.isDenoise && !st.includeDenoise) return text;
  const active = activeReplaceRules(st.rules);
  if (!active.length) return text;
  return applyReplaceRules(text, active).text;
}

export interface LiveQueuePreviewItem {
  promptId: string;
  queueNum: number;
  isStudio: boolean;
  badge: string;
  before: string;
  after: string;
  replacements: number;
  changed: boolean;
  graph: ApiPrompt;
  extraData?: Record<string, unknown>;
}

export interface LiveQueueSnapshot {
  runningCount: number;
  items: LiveQueuePreviewItem[];
  matchedJobs: number;
  totalReplacements: number;
}

function inferQueueBadge(promptId: string, graph: ApiPrompt, extraData?: Record<string, unknown>): string {
  const studioJob = useRuntime.getState().jobs[promptId];
  if (studioJob?.badge) return studioJob.badge;
  const studio = (extraData?.extra_pnginfo as Record<string, unknown> | undefined)?.studio as Record<string, unknown> | undefined;
  if (studio?.profile === 'h3') return 'H3';
  if (studio?.profile === 'krea2') return 'K2';
  const classes = Object.values(graph).map((n) => n.class_type);
  if (classes.some((c) => c.includes('MiniMaxH3'))) return 'H3';
  if (classes.includes('KandinskyImageSRUpscale')) return 'SR';
  return 'QUEUE';
}

/** Inspect ALL currently pending ComfyUI queue items and preview how `rules` will update them. */
export async function inspectLivePendingQueue(rules?: ReplaceRule[]): Promise<LiveQueueSnapshot> {
  const active = activeReplaceRules(rules ?? usePromptReplace.getState().rules);
  const q = await comfy.getQueue();
  const pendingEntries = [...(q.queue_pending ?? [])].sort((a, b) => a[0] - b[0]);

  let matchedJobs = 0;
  let totalReplacements = 0;
  const items: LiveQueuePreviewItem[] = pendingEntries.map((entry) => {
    const [queueNum, promptId, graph, extraData] = entry;
    const res = applyReplaceToGraph(graph, active, extraData);
    if (res.changed) {
      matchedJobs += 1;
      totalReplacements += res.replacements;
    }
    return {
      promptId,
      queueNum,
      isStudio: isStudioPendingJob(promptId),
      badge: inferQueueBadge(promptId, graph, extraData),
      before: res.before,
      after: res.after,
      replacements: res.replacements,
      changed: res.changed,
      graph: res.graph,
      extraData: res.extraData,
    };
  });

  return {
    runningCount: q.queue_running?.length ?? 0,
    items,
    matchedJobs,
    totalReplacements,
  };
}

/**
 * Rewrite ALL matching pending jobs in ComfyUI's live queue (leaving the running job untouched):
 * - Studio-tracked pending jobs are cleanly swapped via requeuePendingStudioJob so live previews & history keep working.
 * - Pre-reload / external pending ComfyUI jobs are deleted and re-queued with updated positive prompt nodes & extra_data.
 */
export async function applyReplaceToLiveQueue(rules?: ReplaceRule[]): Promise<{
  updated: number;
  skippedRunning: number;
  failed: number;
  totalReplacements: number;
}> {
  const active = activeReplaceRules(rules ?? usePromptReplace.getState().rules);
  const rt = useRuntime.getState();
  if (!active.length) {
    rt.notify('info', 'Add or enable at least one Find -> Replace rule first.');
    return { updated: 0, skippedRunning: 0, failed: 0, totalReplacements: 0 };
  }

  const q = await comfy.getQueue();
  const runningIds = new Set((q.queue_running ?? []).map((e) => e[1]));
  const pendingEntries = [...(q.queue_pending ?? [])].sort((a, b) => a[0] - b[0]);

  const targets = pendingEntries
    .filter((e) => !runningIds.has(e[1]))
    .map((entry) => {
      const [queueNum, promptId, graph, extraData] = entry;
      const res = applyReplaceToGraph(graph, active, extraData);
      return { queueNum, promptId, ...res };
    })
    .filter((t) => t.changed);

  if (!targets.length) {
    rt.notify('info', 'No pending queue jobs matched the active rules.');
    return { updated: 0, skippedRunning: runningIds.size, failed: 0, totalReplacements: 0 };
  }

  // Re-check Studio job state right before mutating each item so a job that just started running is never duplicated
  let updated = 0;
  let skippedRunning = runningIds.size;
  let failed = 0;
  let totalReplacements = 0;

  for (const t of targets) {
    try {
      const studioJob = useRuntime.getState().jobs[t.promptId];
      if (studioJob) {
        if (!isStudioPendingJob(t.promptId)) {
          skippedRunning += 1;
          continue;
        }
        const swapped = await requeuePendingStudioJob(t.promptId, t.graph, t.after, t.extraData);
        if (swapped) {
          updated += 1;
          totalReplacements += t.replacements;
        } else {
          skippedRunning += 1;
        }
        continue;
      }
      // External / pre-reload pending ComfyUI job: delete old id and re-queue mutated graph preserving extra_data
      await comfy.deleteFromQueue([t.promptId]);
      const extra = t.extraData ? { ...t.extraData } : undefined;
      if (extra && 'client_id' in extra) delete extra.client_id;
      await comfy.queuePrompt(t.graph, extra ? { extra_data: extra } : {});
      updated += 1;
      totalReplacements += t.replacements;
    } catch {
      failed += 1;
    }
  }

  if (failed > 0) {
    rt.notify('error', `Updated ${updated} queued job${updated === 1 ? '' : 's'} (${failed} could not be replaced — may have already started).`);
  } else {
    rt.notify(
      'info',
      `Replaced ${totalReplacements} match${totalReplacements === 1 ? '' : 'es'} across ${updated} pending job${updated === 1 ? '' : 's'}`,
    );
  }
  return { updated, skippedRunning, failed, totalReplacements };
}
