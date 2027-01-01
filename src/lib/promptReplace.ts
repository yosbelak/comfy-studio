/**
 * Pure prompt word/phrase find-and-replace engine:
 * - Ordered rule stack with Whole-word (default ON), Case-sensitive, and Regex toggles
 * - Safe literal replacement ($100 won't be treated as a regex backreference unless regex is ON)
 * - Automatic whitespace/comma cleanup when a rule deletes text (empty replacement)
 * - Bulk `find => replace` parser/formatter
 * - ComfyUI ApiPrompt positive-node extractor & mutator for updating live queued jobs
 */
import type { ApiNode, ApiPrompt } from '@/types/comfy';

export interface ReplaceRule {
  id: string;
  find: string;
  replace: string;
  enabled: boolean;
  wholeWord: boolean;
  caseSensitive: boolean;
  regex: boolean;
}

export interface ReplacePreset {
  id: string;
  label: string;
  rules: Omit<ReplaceRule, 'id'>[];
}

export interface ReplaceResult {
  text: string;
  replacements: number;
  matchedRules: number;
  changed: boolean;
}

export interface DiffSegment {
  kind: 'same' | 'removed' | 'added';
  text: string;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Compile a single rule into a global RegExp, returning an error string for invalid regexes. */
export function compileRule(rule: Pick<ReplaceRule, 'find' | 'wholeWord' | 'caseSensitive' | 'regex'>): {
  re: RegExp | null;
  error?: string;
} {
  if (!rule.find) return { re: null };
  const flags = rule.caseSensitive ? 'g' : 'gi';
  try {
    if (rule.regex) {
      return { re: new RegExp(rule.find, flags) };
    }
    let pattern = escapeRegExp(rule.find);
    if (rule.wholeWord) {
      // Only add word boundaries on edges that actually start/end with a word char,
      // so tags like "<Video 1>" or hyphenated phrases still match cleanly.
      const lead = /^\w/.test(rule.find) ? '\\b' : '';
      const trail = /\w$/.test(rule.find) ? '\\b' : '';
      pattern = `${lead}${pattern}${trail}`;
    }
    return { re: new RegExp(pattern, flags) };
  } catch (e) {
    return { re: null, error: e instanceof Error ? e.message : 'Invalid regex' };
  }
}

/** Clean up stray double spaces or empty comma runs left behind after deleting words/phrases. */
export function tidyReplacedPrompt(text: string): string {
  return text
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +([,.;:!?])/g, '$1')
    .replace(/(?:,\s*){2,}/g, ', ')
    .replace(/^[ \t]*,[ \t]*/gm, '')
    .replace(/[ \t]*,[ \t]*$/gm, '')
    .replace(/[ \t]+$/gm, '')
    .trim();
}

/** Apply an ordered stack of Find -> Replace rules to a single prompt string. */
export function applyReplaceRules(input: string, rules: ReplaceRule[]): ReplaceResult {
  if (!input || !rules.length) {
    return { text: input, replacements: 0, matchedRules: 0, changed: false };
  }
  let current = input;
  let totalReplacements = 0;
  let matchedRules = 0;
  let hadDeletion = false;

  for (const rule of rules) {
    if (!rule.enabled || !rule.find) continue;
    const { re } = compileRule(rule);
    if (!re) continue;
    let hits = 0;
    const next = rule.regex
      ? current.replace(re, (...args) => {
          const match = args[0] as string;
          if (!match) return match; // never loop on zero-width empty matches
          hits += 1;
          // Apply standard regex capture replacement ($1, $&, etc.) on this single match
          return match.replace(new RegExp(re.source, rule.caseSensitive ? '' : 'i'), rule.replace);
        })
      : current.replace(re, () => {
          hits += 1;
          return rule.replace;
        });
    if (hits > 0) {
      current = next;
      totalReplacements += hits;
      matchedRules += 1;
      if (rule.replace === '') hadDeletion = true;
    }
  }

  if (hadDeletion && totalReplacements > 0) {
    current = tidyReplacedPrompt(current);
  }

  return {
    text: current,
    replacements: totalReplacements,
    matchedRules,
    changed: current !== input,
  };
}

/** Word-level diff preview for highlighting removed vs added words in the UI. */
export function previewWordDiff(before: string, after: string): DiffSegment[] {
  if (before === after) return before ? [{ kind: 'same', text: before }] : [];
  const a = before.split(/(\s+)/);
  const b = after.split(/(\s+)/);
  // Keep diff fast even on very long prompts by trimming common prefix/suffix first
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const segs: DiffSegment[] = [];
  const push = (kind: DiffSegment['kind'], text: string) => {
    if (!text) return;
    const prev = segs[segs.length - 1];
    if (prev && prev.kind === kind) prev.text += text;
    else segs.push({ kind, text });
  };

  if (start > 0) push('same', a.slice(0, start).join(''));

  // LCS on the middle slice when reasonably sized; clean single swap fallback if huge
  if (midA.length * midB.length <= 20000) {
    const m = midA.length;
    const n = midB.length;
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        push('same', midA[i]);
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        push('removed', midA[i]);
        i++;
      } else {
        push('added', midB[j]);
        j++;
      }
    }
    while (i < m) push('removed', midA[i++]);
    while (j < n) push('added', midB[j++]);
  } else {
    push('removed', midA.join(''));
    push('added', midB.join(''));
  }

  if (endA < a.length) push('same', a.slice(endA).join(''));
  return segs;
}

/**
 * Parse bulk pasted rule lines:
 *   `blonde hair => black bob`
 *   `studio lighting -> sunset window light`
 *   `watermark =>`   (empty right side deletes the word)
 * Supports `=>`, `->`, `=`, or tab separator. Lines starting with `# ` are comments.
 */
export function parseBulkRules(raw: string): Omit<ReplaceRule, 'id'>[] {
  const out: Omit<ReplaceRule, 'id'>[] = [];
  for (const rawLine of raw.replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trim();
    if (!line || /^#(\s|$)/.test(line)) continue;
    const sep = line.match(/\s*(?:=>|->|\t)\s*/);
    let find = '';
    let replace = '';
    if (sep && sep.index !== undefined) {
      find = line.slice(0, sep.index).trim();
      replace = line.slice(sep.index + sep[0].length).trim();
    } else {
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      find = line.slice(0, eq).trim();
      replace = line.slice(eq + 1).trim();
    }
    if (!find) continue;
    out.push({
      find,
      replace,
      enabled: true,
      wholeWord: true,
      caseSensitive: false,
      regex: false,
    });
  }
  return out;
}

export function formatBulkRules(rules: Pick<ReplaceRule, 'find' | 'replace'>[]): string {
  return rules
    .filter((r) => r.find.trim())
    .map((r) => (r.replace ? `${r.find} => ${r.replace}` : `${r.find} =>`))
    .join('\n');
}

// -------------------------------------------- ComfyUI live-queue graph helpers

/** Return the positive prompt field name if this node encodes a positive prompt (never negative/LLM nodes). */
export function positivePromptField(nodeId: string, node: ApiNode): 'text' | 'prompt' | null {
  if (!node || !node.inputs) return null;
  const ct = node.class_type;
  const title = (node._meta?.title ?? '').toLowerCase();
  if (nodeId === 'neg' || nodeId.endsWith('_neg') || title.includes('negative')) return null;

  if (ct === 'MiniMaxH3ImageConditioning' || ct === 'MiniMaxH3RefModTextEncode' || ct === 'PH3ImageConditioning') {
    return typeof node.inputs.prompt === 'string' && node.inputs.prompt.trim().length > 0 ? 'prompt' : null;
  }
  if (ct === 'CLIPTextEncode' || ct === 'CLIPTextEncodeFlux' || ct === 'CLIPTextEncodeSDXL') {
    return typeof node.inputs.text === 'string' && node.inputs.text.trim().length > 0 ? 'text' : null;
  }
  return null;
}

/** Extract the human-readable positive prompt from a queued ComfyUI graph + optional extra_data. */
export function extractGraphPrompt(graph: ApiPrompt, extraData?: Record<string, unknown>): string {
  const studio = (extraData?.extra_pnginfo as Record<string, unknown> | undefined)?.studio as Record<string, unknown> | undefined;
  if (studio) {
    const pos = typeof studio.positive === 'string' ? studio.positive.trim() : '';
    if (pos) return pos;
    const cap = typeof (studio.img2img as Record<string, unknown> | undefined)?.caption === 'string'
      ? String((studio.img2img as Record<string, unknown>).caption).trim()
      : '';
    if (cap) return cap;
  }
  for (const [id, node] of Object.entries(graph)) {
    const field = positivePromptField(id, node);
    if (field) return String(node.inputs[field]);
  }
  return '';
}

/**
 * Clone a queued ComfyUI ApiPrompt (+ extra_data) and apply Find -> Replace rules to every positive prompt node
 * and embedded studio request metadata, leaving negative prompts, seeds, models, and LoRAs untouched.
 */
export function applyReplaceToGraph(
  graph: ApiPrompt,
  rules: ReplaceRule[],
  extraData?: Record<string, unknown>,
): {
  graph: ApiPrompt;
  extraData?: Record<string, unknown>;
  before: string;
  after: string;
  replacements: number;
  changed: boolean;
} {
  const before = extractGraphPrompt(graph, extraData);
  const nextGraph: ApiPrompt = structuredClone(graph);
  const nextExtra = extraData ? (structuredClone(extraData) as Record<string, unknown>) : undefined;

  let changed = false;
  let maxReplacements = 0;

  for (const [id, node] of Object.entries(nextGraph)) {
    const field = positivePromptField(id, node);
    if (!field) continue;
    const res = applyReplaceRules(String(node.inputs[field]), rules);
    if (res.changed) {
      node.inputs[field] = res.text;
      changed = true;
      if (res.replacements > maxReplacements) maxReplacements = res.replacements;
    }
  }

  // Keep embedded studio request metadata in sync so history displays the replaced prompt
  const studio = (nextExtra?.extra_pnginfo as Record<string, unknown> | undefined)?.studio as Record<string, unknown> | undefined;
  if (studio) {
    if (typeof studio.positive === 'string' && studio.positive.trim()) {
      const r = applyReplaceRules(studio.positive, rules);
      if (r.changed) {
        studio.positive = r.text;
        changed = true;
        if (r.replacements > maxReplacements) maxReplacements = r.replacements;
      }
    }
    const i2i = studio.img2img as Record<string, unknown> | undefined;
    if (i2i && typeof i2i.caption === 'string' && i2i.caption.trim()) {
      const r = applyReplaceRules(i2i.caption, rules);
      if (r.changed) {
        i2i.caption = r.text;
        changed = true;
        if (r.replacements > maxReplacements) maxReplacements = r.replacements;
      }
    }
  }

  const after = changed ? extractGraphPrompt(nextGraph, nextExtra) : before;
  return { graph: nextGraph, extraData: nextExtra, before, after, replacements: maxReplacements, changed };
}
