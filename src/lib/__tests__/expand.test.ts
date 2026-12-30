import { describe, expect, it } from 'vitest';
import { buildExpandPrompt, capWords, cleanExpansion, countWords, formatExpandUserPrompt, resolveExpandMode, systemPrompt } from '@/services/expand';
import { buildLmStudioChatPrompt, captionerLabel, captionerSubLabel, interrogatorOptions, isJoyCaption, isQwen38, JOYCAPTION_ID, JOYCAPTION_MODEL, pickCaptioner, QWEN38_27B_ID, QWEN38_27B_MODEL } from '@/services/interrogate';

describe('prompt expander', () => {
  it('cleans labels, markdown, think blocks, JSON wrappers and quotes', () => {
    expect(cleanExpansion('<think>x</think>**Prompt:** "A red fox\nin snow."')).toBe('A red fox in snow.');
    expect(
      cleanExpansion(
        '<think>plan</think>```json\n{"expanded_caption":"The man in <Picture 1> is <Subject 1>. The target image shows <Subject 1> laughing.","target_aspect_ratio":"3:2"}\n```',
      ),
    ).toBe('The man in <Picture 1> is <Subject 1>. The target image shows <Subject 1> laughing.');
  });
  it('strips markdown but never touches quoted sign text, numbers or names', () => {
    expect(cleanExpansion('A **neon** sign reads "OPEN *24* HOURS #1" above a _red_ door, player #10, file snake_case')).toBe(
      'A neon sign reads "OPEN *24* HOURS #1" above a red door, player #10, file snake_case',
    );
    expect(cleanExpansion('## Prompt:\n"A **red** fox"')).toBe('A red fox');
    expect(cleanExpansion('**"A red fox"**')).toBe('A red fox');
    expect(cleanExpansion('"A sign reads "OPEN *24*" in neon"')).toBe('A sign reads "OPEN *24*" in neon');
    expect(cleanExpansion('"OPEN" glows beside "CLOSED"')).toBe('"OPEN" glows beside "CLOSED"');
  });
  it('drops thinking that was cut off or lost its opening tag', () => {
    expect(cleanExpansion('<think>first I will')).toBe('');
    expect(cleanExpansion('first I will</think>\nA red fox')).toBe('A red fox');
  });
  it('resolves Expand mode strictly to Krea 2 when Krea 2 is selected, and syncs H3 T2I / H3 Ref on H3', () => {
    expect(resolveExpandMode('auto', 'krea2', 0)).toBe('krea2');
    expect(resolveExpandMode('auto', 'krea2', 2)).toBe('krea2');
    expect(resolveExpandMode('h3-ref', 'krea2', 2)).toBe('krea2');
    expect(resolveExpandMode('h3-t2i', 'krea2', 0)).toBe('krea2');
    expect(resolveExpandMode('auto', 'h3', 0)).toBe('h3-t2i');
    expect(resolveExpandMode('auto', 'h3', 2)).toBe('h3-ref');
    expect(resolveExpandMode('h3-ref', 'h3', 0)).toBe('h3-ref');
    expect(resolveExpandMode('h3-t2i', 'h3', 2)).toBe('h3-t2i');
  });
  it('builds MiniMax H3 Reference prompts with active <Picture N> slots, labels, and <Subject N> rules', () => {
    const refs = [
      { id: '1', image: { filename: 'img_01.jpg', subfolder: 'studio_h3_refs', type: 'input' as const }, enabled: true, label: 'Barack Obama' },
      { id: '2', image: { filename: 'skip.jpg', subfolder: 'studio_h3_refs', type: 'input' as const }, enabled: false, label: 'Ignored' },
      { id: '3', image: { filename: 'trump.png', subfolder: 'studio_h3_refs', type: 'input' as const }, enabled: true },
    ];
    expect(systemPrompt('h3-ref')).toContain('<Picture N>');
    expect(systemPrompt('h3-ref')).toContain('<Subject 1>');
    expect(systemPrompt('h3-t2i')).toContain('MiniMax H3 Image');
    const userMsg = formatExpandUserPrompt('obama laughing beside trump', 'h3-ref', refs);
    expect(userMsg).toContain('- <Picture 1>: Barack Obama (file: img_01.jpg)');
    expect(userMsg).toContain('- <Picture 2>: trump.png');
    expect(userMsg).not.toContain('skip.jpg');
    const graph = buildExpandPrompt('obama laughing beside trump', { clip_name: 'qwen3.5_9b.safetensors', type: 'moss_image' }, { mode: 'h3-ref', refs });
    expect(graph.gen.inputs.max_length).toBe(768);
    expect(String(graph.gen.inputs.prompt)).toContain('Barack Obama (file: img_01.jpg)');
    expect(String(graph.gen.inputs.prompt)).toContain('The target image');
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
  it('offers Qwen3.8 27B and JoyCaption Beta One next to the local models', () => {
    const local = ['qwen3.5_9b_uncensored_int8_convrot.safetensors'];
    expect(interrogatorOptions(local).map((o) => o.clip_name)).toEqual([local[0], QWEN38_27B_ID, JOYCAPTION_ID]);
    expect(pickCaptioner(local, QWEN38_27B_ID)?.clip_name).toBe(QWEN38_27B_ID);
    expect(pickCaptioner(local, JOYCAPTION_ID)?.clip_name).toBe(JOYCAPTION_ID);
    expect(pickCaptioner([], '')?.clip_name).toBe(QWEN38_27B_ID);
    expect(isQwen38(QWEN38_27B_ID)).toBe(true);
    expect(isJoyCaption(JOYCAPTION_ID)).toBe(true);
    expect(captionerLabel(QWEN38_27B_ID)).toBe('Qwen3.8 27B Heretic');
    expect(captionerSubLabel(QWEN38_27B_ID)).toBe('mradermacher · LM Studio');
    expect(captionerLabel(JOYCAPTION_ID)).toBe('JoyCaption Beta One');
    expect(captionerSubLabel(JOYCAPTION_ID)).toBe('Q8_0 · NSFW · LM Studio');
  });
  it('builds queueable StudioLMStudioChat graphs for text and vision', () => {
    const textGraph = buildLmStudioChatPrompt({ model: QWEN38_27B_MODEL, system: 'sys', prompt: 'Seed:\na cafe', seed: 42 });
    expect(textGraph.load).toBeUndefined();
    expect(textGraph.gen.class_type).toBe('StudioLMStudioChat');
    expect(textGraph.gen.inputs.model).toBe(QWEN38_27B_MODEL);
    expect(textGraph.out.inputs.source).toEqual(['gen', 0]);

    const imgGraph = buildLmStudioChatPrompt({
      model: JOYCAPTION_MODEL,
      prompt: 'Describe',
      image: { filename: 'a.png', subfolder: 'sub', type: 'output' },
      seed: 7,
    });
    expect(imgGraph.load.inputs.image).toBe('sub/a.png [output]');
    expect(imgGraph.gen.inputs.image).toEqual(['load', 0]);
    expect(imgGraph.gen.inputs.model).toBe(JOYCAPTION_MODEL);
  });
});
