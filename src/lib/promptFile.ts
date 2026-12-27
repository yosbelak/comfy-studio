/**
 * Parse generated `.txt` prompt files into individual prompts for batch queueing.
 * Supports one-per-line lists, blank-line separated paragraphs, and `---` delimited blocks,
 * with optional stripping of LLM list prefixes (`1. `, `2) `, `#3 `, `- `, `Prompt 1: `).
 * Lines that start with `# ` are comments.
 */

export type PromptSplitMode = 'lines' | 'paragraphs' | 'divider';

const COMMENT_RE = /^#+(\s|$)/; // "# note", not "#1 a cat"
const NUMBERING_RE = /^(?:(?:prompt|scene|image)\s*#?\d+\s*[:.)-]\s*|#\d+[:.)-]?\s+|\d+\s*[.):-]\s+|[-*•]\s+)/i;
const EQUALS_LINE_RE = /^\s*={3,}(?:.*={3,})?\s*$/;
const EQUALS_INLINE_RE = /^={3,}[^=\n]*={3,}\s*/;
const DIVIDER_LINE_RE = /^\s*(?:---+|\*{3,}|={3,}(?:.*={3,})?)\s*$/m;

/** Detect the most likely split mode for raw `.txt` content. */
export function detectSplitMode(raw: string): PromptSplitMode {
  const text = raw.replace(/\r\n?/g, '\n').trim();
  if (!text) return 'lines';
  if (DIVIDER_LINE_RE.test(text)) return 'divider';
  // If there are blank-line blocks and at least one block spans multiple lines, treat as paragraphs
  if (/\n\s*\n/.test(text)) {
    const blocks = text.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
    if (blocks.length > 1 && blocks.some((b) => b.includes('\n'))) return 'paragraphs';
  }
  return 'lines';
}

/** True when at least half of non-empty items begin with list numbering or bullets. */
export function looksNumbered(items: string[]): boolean {
  if (!items.length) return false;
  const hits = items.filter((s) => NUMBERING_RE.test(s)).length;
  return hits >= Math.ceil(items.length / 2);
}

/** Parse raw text into clean prompt strings. */
export function parsePromptText(
  raw: string,
  opts: { mode?: PromptSplitMode; stripNumbering?: boolean; stripEquals?: boolean } = {},
): string[] {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const mode = opts.mode ?? detectSplitMode(text);
  const stripEquals = opts.stripEquals ?? true;
  let chunks: string[];

  if (mode === 'divider') {
    chunks = text.split(DIVIDER_LINE_RE);
  } else if (mode === 'paragraphs') {
    chunks = text.split(/\n\s*\n/);
  } else {
    chunks = text.split('\n');
  }

  const out: string[] = [];
  for (const rawChunk of chunks) {
    const lines = rawChunk
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !COMMENT_RE.test(l) && !(stripEquals && EQUALS_LINE_RE.test(l)));
    if (!lines.length) continue;
    let prompt = lines.join(' ').replace(/\s+/g, ' ').trim();
    if (stripEquals) {
      prompt = prompt.replace(EQUALS_INLINE_RE, '').replace(/\s*={3,}\s*/g, ' ').trim();
    }
    if (opts.stripNumbering) {
      prompt = prompt.replace(NUMBERING_RE, '').trim();
    }
    if (prompt) out.push(prompt);
  }
  return out;
}
