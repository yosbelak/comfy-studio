import { describe, expect, it } from 'vitest';
import { detectSplitMode, looksNumbered, parsePromptText } from '@/lib/promptFile';

describe('promptFile parser', () => {
  it('parses one-per-line lists, ignoring blanks, comments, and UTF-8 BOM', () => {
    const raw = '\uFEFF# batch prompts\r\n\r\nEditorial portrait in warm window light\r\n\r\nRainy neon Tokyo alley at midnight\r\n';
    expect(detectSplitMode(raw)).toBe('lines');
    expect(parsePromptText(raw)).toEqual([
      'Editorial portrait in warm window light',
      'Rainy neon Tokyo alley at midnight',
    ]);
  });

  it('detects and strips LLM list numbering and Prompt N: prefixes', () => {
    const raw = '1. First sunlit portrait\n2) Second studio shot\nPrompt 3: Third golden-hour scene\n- Fourth candid photo';
    const unstripped = parsePromptText(raw, { mode: 'lines', stripNumbering: false });
    expect(looksNumbered(unstripped)).toBe(true);
    expect(parsePromptText(raw, { mode: 'lines', stripNumbering: true })).toEqual([
      'First sunlit portrait',
      'Second studio shot',
      'Third golden-hour scene',
      'Fourth candid photo',
    ]);
  });

  it('keeps #-numbered prompts and only skips "# " comment lines', () => {
    const raw = '# my list\n#1 A cat on a sofa\n#2: A dog in the rain\n## night\nA bird';
    expect(parsePromptText(raw, { stripNumbering: true })).toEqual(['A cat on a sofa', 'A dog in the rain', 'A bird']);
    expect(looksNumbered(parsePromptText(raw))).toBe(true);
  });

  it('auto-detects multi-line paragraphs separated by blank lines', () => {
    const raw = 'Close-up editorial portrait\nwith soft window light.\n\nWide architectural shot\nof a brutalist concrete hall.';
    expect(detectSplitMode(raw)).toBe('paragraphs');
    expect(parsePromptText(raw)).toEqual([
      'Close-up editorial portrait with soft window light.',
      'Wide architectural shot of a brutalist concrete hall.',
    ]);
  });

  it('auto-detects --- dividers', () => {
    const raw = 'Prompt 1:\nA foggy mountain ridge at dawn.\n---\nPrompt 2:\nA cozy cafe interior on a rainy night.';
    expect(detectSplitMode(raw)).toBe('divider');
    expect(parsePromptText(raw, { stripNumbering: true })).toEqual([
      'A foggy mountain ridge at dawn.',
      'A cozy cafe interior on a rainy night.',
    ]);
  });

  it('auto-detects and strips === filename === headers and === dividers', () => {
    const raw = '=== 494427631_portrait.jpg ===\nEditorial close-up portrait near a sunlit window.\n\n=== 500123456_cafe.png ===\nA cozy cafe on a rainy evening.\n===\nA foggy mountain ridge at dawn.';
    expect(detectSplitMode(raw)).toBe('divider');
    expect(parsePromptText(raw)).toEqual([
      'Editorial close-up portrait near a sunlit window.',
      'A cozy cafe on a rainy evening.',
      'A foggy mountain ridge at dawn.',
    ]);
    // Also strips === headers cleanly when user switches to Lines mode
    expect(parsePromptText(raw, { mode: 'lines', stripEquals: true })).toEqual([
      'Editorial close-up portrait near a sunlit window.',
      'A cozy cafe on a rainy evening.',
      'A foggy mountain ridge at dawn.',
    ]);
  });
});
