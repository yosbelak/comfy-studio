import { describe, expect, it } from 'vitest';
import { buildExpandPrompt, capWords, cleanExpansion, countWords } from '@/services/expand';
import { buildLmStudioChatPrompt, captionerLabel, captionerSubLabel, expanderOptions, interrogatorOptions, isJoyCaption, isQwen38, JOYCAPTION_ID, JOYCAPTION_MODEL, pickCaptioner, pickExpander, QWEN38_27B_ID, QWEN38_27B_MODEL, QWEN4_ID } from '@/services/interrogate';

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
  it('offers Qwen3.8 27B, Qwen4 and JoyCaption Beta One in Interrogate, and Qwen3.8 27B and Qwen4 in Expand', () => {
    const local = ['qwen3.5_9b_uncensored_int8_convrot.safetensors'];
    expect(interrogatorOptions(local).map((o) => o.clip_name)).toEqual([local[0], QWEN38_27B_ID, QWEN4_ID, JOYCAPTION_ID]);
    expect(expanderOptions(local).map((o) => o.clip_name)).toEqual([local[0], QWEN38_27B_ID, QWEN4_ID]);
    expect(pickCaptioner(local, QWEN38_27B_ID)?.clip_name).toBe(QWEN38_27B_ID);
    expect(pickCaptioner(local, JOYCAPTION_ID)?.clip_name).toBe(JOYCAPTION_ID);
    expect(pickExpander(local, QWEN4_ID)?.clip_name).toBe(QWEN4_ID);
    expect(pickExpander(local, JOYCAPTION_ID)?.clip_name).toBe(local[0]);
    expect(pickCaptioner([], '')?.clip_name).toBe(QWEN38_27B_ID);
    expect(isQwen38(QWEN38_27B_ID)).toBe(true);
    expect(isJoyCaption(JOYCAPTION_ID)).toBe(true);
    expect(captionerLabel(QWEN38_27B_ID)).toBe('Qwen3.8 27B Heretic');
    expect(captionerSubLabel(QWEN38_27B_ID)).toBe('mradermacher · LM Studio');
    expect(captionerLabel(JOYCAPTION_ID)).toBe('JoyCaption Beta One');
    expect(captionerLabel(QWEN4_ID)).toBe('Qwen4 35B-A3B');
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
