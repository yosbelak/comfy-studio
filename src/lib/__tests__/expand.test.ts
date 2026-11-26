import { describe, expect, it } from 'vitest';
import { buildExpandPrompt, capWords, cleanExpansion, countWords } from '@/services/expand';

describe('prompt expander', () => {
  it('cleans labels, markdown, think blocks and quotes', () => {
    expect(cleanExpansion('<think>x</think>**Prompt:** "A red fox\nin snow."')).toBe('A red fox in snow.');
  });
  it('caps words on a sentence end when it can', () => {
    const text = `${'word '.repeat(200)}end. ${'more '.repeat(100)}`;
    const out = capWords(text, 250);
    expect(out.endsWith('end.')).toBe(true);
    expect(countWords(out)).toBe(201);
    expect(capWords('short one', 250)).toBe('short one');
    expect(capWords('a, b, c, d', 3)).toBe('a, b, c.');
  });
  it('builds one TextGenerate graph on the given captioner', () => {
    const p = buildExpandPrompt('a cafe', { clip_name: 'qwen3.5_9b.safetensors', type: 'moss_image' } as never);
    expect(p.clip.inputs.clip_name).toBe('qwen3.5_9b.safetensors');
    expect(String(p.gen.inputs.prompt)).toMatch(/Seed:\na cafe$/);
  });
});
