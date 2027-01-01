import { describe, expect, it } from 'vitest';
import {
  applyReplaceRules,
  applyReplaceToGraph,
  compileRule,
  extractGraphPrompt,
  formatBulkRules,
  parseBulkRules,
  positivePromptField,
  previewWordDiff,
  tidyReplacedPrompt,
  type ReplaceRule,
} from '@/lib/promptReplace';
import type { ApiPrompt } from '@/types/comfy';

const rule = (partial: Partial<ReplaceRule> & Pick<ReplaceRule, 'find' | 'replace'>): ReplaceRule => ({
  id: 'r1',
  enabled: true,
  wholeWord: true,
  caseSensitive: false,
  regex: false,
  ...partial,
});

describe('promptReplace engine', () => {
  it('respects whole-word boundaries by default (man does not touch woman)', () => {
    const res = applyReplaceRules('A woman beside a man in a manor', [rule({ find: 'man', replace: 'knight' })]);
    expect(res).toEqual({
      text: 'A woman beside a knight in a manor',
      replacements: 1,
      matchedRules: 1,
      changed: true,
    });
  });

  it('supports substring matching when wholeWord is OFF', () => {
    const res = applyReplaceRules('A woman beside a man', [rule({ find: 'man', replace: 'person', wholeWord: false })]);
    expect(res.text).toBe('A woperson beside a person');
    expect(res.replacements).toBe(2);
  });

  it('handles non-word edges cleanly in whole-word mode (e.g. <Video 1>)', () => {
    const res = applyReplaceRules('Keep <Video 1> lighting on <Video 1>', [rule({ find: '<Video 1>', replace: '<Picture 1>' })]);
    expect(res.text).toBe('Keep <Picture 1> lighting on <Picture 1>');
    expect(res.replacements).toBe(2);
  });

  it('supports case-insensitive (default) and case-sensitive modes', () => {
    const ci = applyReplaceRules('Red dress, RED shoes', [rule({ find: 'red', replace: 'emerald' })]);
    expect(ci.text).toBe('emerald dress, emerald shoes');

    const cs = applyReplaceRules('Red dress, RED shoes, red hat', [rule({ find: 'RED', replace: 'emerald', caseSensitive: true })]);
    expect(cs.text).toBe('Red dress, emerald shoes, red hat');
    expect(cs.replacements).toBe(1);
  });

  it('chains multiple ordered rules sequentially and skips disabled rules', () => {
    const res = applyReplaceRules('A blonde woman in a red dress', [
      rule({ id: '1', find: 'blonde', replace: 'silver-haired' }),
      rule({ id: '2', find: 'red', replace: 'blue', enabled: false }),
      rule({ id: '3', find: 'silver-haired woman', replace: 'elf queen' }),
    ]);
    expect(res.text).toBe('A elf queen in a red dress');
    expect(res.matchedRules).toBe(2);
    expect(res.replacements).toBe(2);
  });

  it('keeps literal $ tokens safe when regex is OFF, and supports $1 captures when regex is ON', () => {
    const lit = applyReplaceRules('cost is price here', [rule({ find: 'price', replace: '$100 ($&)' })]);
    expect(lit.text).toBe('cost is $100 ($&) here');

    const rx = applyReplaceRules('photo of 35mm lens and 85mm lens', [
      rule({ find: '(\\d+)mm', replace: '$1-millimeter', regex: true }),
    ]);
    expect(rx.text).toBe('photo of 35-millimeter lens and 85-millimeter lens');
    expect(rx.replacements).toBe(2);
  });

  it('gracefully reports invalid regex without throwing and ignores it during apply', () => {
    const compiled = compileRule({ find: '(unclosed', wholeWord: true, caseSensitive: false, regex: true });
    expect(compiled.re).toBeNull();
    expect(compiled.error).toBeTruthy();

    const res = applyReplaceRules('hello world', [rule({ find: '(unclosed', replace: 'x', regex: true })]);
    expect(res).toEqual({ text: 'hello world', replacements: 0, matchedRules: 0, changed: false });
  });

  it('tidies stray spaces and commas when a rule deletes text', () => {
    const res = applyReplaceRules('portrait, watermark, lowres, cinematic light', [
      rule({ id: '1', find: 'watermark', replace: '' }),
      rule({ id: '2', find: 'lowres', replace: '' }),
    ]);
    expect(res.text).toBe('portrait, cinematic light');
    expect(tidyReplacedPrompt(' ,  hello , , world , ')).toBe('hello, world');
  });

  it('generates word-level diff segments', () => {
    const segs = previewWordDiff('A blonde woman at sunset', 'A brunette woman at dusk');
    expect(segs).toEqual([
      { kind: 'same', text: 'A ' },
      { kind: 'removed', text: 'blonde' },
      { kind: 'added', text: 'brunette' },
      { kind: 'same', text: ' woman at ' },
      { kind: 'removed', text: 'sunset' },
      { kind: 'added', text: 'dusk' },
    ]);
  });

  it('parses and formats bulk rule lists across =>, ->, =, and tab separators', () => {
    const parsed = parseBulkRules(`
      # comment line
      blonde hair => jet-black bob
      studio lighting -> warm sunset light
      red dress\temerald silk gown
      35mm = 85mm
      watermark =>
    `);
    expect(parsed).toHaveLength(5);
    expect(parsed.map((r) => [r.find, r.replace])).toEqual([
      ['blonde hair', 'jet-black bob'],
      ['studio lighting', 'warm sunset light'],
      ['red dress', 'emerald silk gown'],
      ['35mm', '85mm'],
      ['watermark', ''],
    ]);
    expect(formatBulkRules(parsed)).toBe(
      'blonde hair => jet-black bob\nstudio lighting => warm sunset light\nred dress => emerald silk gown\n35mm => 85mm\nwatermark =>',
    );
  });
});

describe('ComfyUI graph prompt extraction & rewriting', () => {
  const sampleGraph: ApiPrompt = {
    pos: { class_type: 'CLIPTextEncode', inputs: { text: 'A red fox in snow', clip: ['clip', 0] }, _meta: { title: 'Positive Prompt' } },
    neg: { class_type: 'CLIPTextEncode', inputs: { text: 'red artifacts, blurry', clip: ['clip', 0] }, _meta: { title: 'Negative Prompt' } },
    h3: { class_type: 'MiniMaxH3ImageConditioning', inputs: { prompt: 'A red fox in snow' }, _meta: { title: 'H3 Image' } },
    refmod: { class_type: 'MiniMaxH3RefModTextEncode', inputs: { prompt: 'A red fox in snow' }, _meta: { title: 'RefMod' } },
    k2_neg: { class_type: 'CLIPTextEncode', inputs: { text: 'red blur' }, _meta: { title: 'Krea Negative' } },
    sampler: { class_type: 'KSampler', inputs: { seed: 42, steps: 20 } },
  };

  it('strictly targets positive prompt nodes and skips negative or non-prompt nodes', () => {
    expect(positivePromptField('pos', sampleGraph.pos)).toBe('text');
    expect(positivePromptField('h3', sampleGraph.h3)).toBe('prompt');
    expect(positivePromptField('refmod', sampleGraph.refmod)).toBe('prompt');
    expect(positivePromptField('neg', sampleGraph.neg)).toBeNull();
    expect(positivePromptField('k2_neg', sampleGraph.k2_neg)).toBeNull();
    expect(positivePromptField('sampler', sampleGraph.sampler)).toBeNull();
  });

  it('rewrites positive nodes & studio metadata without mutating original graph, negative nodes, or seeds', () => {
    const extra = { extra_pnginfo: { studio: { profile: 'krea2', positive: 'A red fox in snow', img2img: { caption: 'A red fox in snow' } } } };
    const res = applyReplaceToGraph(sampleGraph, [rule({ find: 'red', replace: 'arctic white' })], extra);

    expect(res.changed).toBe(true);
    expect(res.before).toBe('A red fox in snow');
    expect(res.after).toBe('A arctic white fox in snow');
    expect(res.graph.pos.inputs.text).toBe('A arctic white fox in snow');
    expect(res.graph.h3.inputs.prompt).toBe('A arctic white fox in snow');
    expect(res.graph.refmod.inputs.prompt).toBe('A arctic white fox in snow');
    // Negative prompts and sampler seed stay untouched
    expect(res.graph.neg.inputs.text).toBe('red artifacts, blurry');
    expect(res.graph.k2_neg.inputs.text).toBe('red blur');
    expect(res.graph.sampler.inputs.seed).toBe(42);
    // Original graph is never mutated
    expect(sampleGraph.pos.inputs.text).toBe('A red fox in snow');
    // Embedded studio metadata is synced
    expect(extractGraphPrompt(res.graph, res.extraData)).toBe('A arctic white fox in snow');
    const studioMeta = (res.extraData?.extra_pnginfo as { studio: { positive: string; img2img: { caption: string } } }).studio;
    expect(studioMeta.positive).toBe('A arctic white fox in snow');
    expect(studioMeta.img2img.caption).toBe('A arctic white fox in snow');
  });
});
