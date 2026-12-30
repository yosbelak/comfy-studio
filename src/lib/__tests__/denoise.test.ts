import { describe, expect, it, vi } from 'vitest';
import { buildPrompt, profileBadge } from '@/lib/pipelines';

// the persisted store needs a working localStorage before it is imported (Node's own is not usable here)
vi.hoisted(() => {
  const m = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => m.set(k, String(v)), removeItem: (k: string) => m.delete(k) },
  });
});
import { droppedFiles, pastedFiles } from '@/components/hooks';
import { denoisePictures } from '@/components/DenoisePanel';
import { useStudio } from '@/store/studio';

describe('Denoise tool request', () => {
  const image = { filename: 'fox.png', subfolder: 'studio_img2img', type: 'input' as const };

  it('runs Krea 2 image-to-image whatever engine is selected, without the prompt box text', () => {
    useStudio.setState({ profile: 'h3', positive: 'a prompt for H3', img2img: { enabled: false, image, denoise: 0.4, autoCaption: true, caption: 'a fox in snow' } });
    const r = useStudio.getState().buildRequest('denoise');
    expect(r.profile).toBe('krea2');
    expect(r.positive).toBe('');
    expect(r.img2img?.image).toEqual(image);
    expect(r.refineLoras).toBeUndefined();
    const { prompt, issues } = buildPrompt(r, 1);
    expect(issues).toEqual([]);
    expect(prompt.i2i_load.inputs.image).toBe('studio_img2img/fox.png [input]');
    expect(Object.values(prompt).find((n) => n.class_type === 'KSampler')?.inputs.denoise).toBe(0.4);
    expect(profileBadge(r)).toBe('K2-I2I');
    expect(profileBadge({ ...r, kandinsky: { model: 'sr', vae: 'ae' } })).toBe('K2-I2I-SR');
  });

  it('leaves the normal Generate request alone', () => {
    const r = useStudio.getState().buildRequest();
    expect(r.profile).toBe('h3');
    expect(r.positive).toBe('a prompt for H3');
    expect(r.img2img).toBeUndefined();
  });

  it('denoisePictures clears old generation prompts (like H3 <Picture 1> tags) so Denoise always reads image captions visually first', () => {
    const pics = denoisePictures([
      {
        id: '1',
        promptId: 'p1',
        images: [image],
        profile: 'h3',
        badge: 'H3-REF',
        createdAt: 0,
        durationMs: 1000,
        request: { ...useStudio.getState().buildRequest(), positive: 'The man in <Picture 1> is <Subject 1>.' },
      },
    ]);
    expect(pics).toEqual([{ image, prompt: '' }]);
  });
});

describe('pasting into a panel', () => {
  const files = [new File(['a'], 'image.png', { type: 'image/png' }), new File(['b'], 'cat.jpg', { type: 'image/jpeg' })];
  const paste = (types: string[], inTextField: boolean) =>
    pastedFiles({ clipboardData: { files, types }, target: { closest: () => (inTextField ? {} : null) } } as unknown as ClipboardEvent);

  it('takes every copied picture, also while the prompt box has the focus', () => {
    expect(paste(['Files'], false)).toEqual(files);
    expect(paste(['Files'], true)).toEqual(files);
  });

  it('leaves copied text to a text field, even when a picture of it comes along', () => {
    expect(paste(['text/plain', 'Files'], true)).toEqual([]);
    expect(paste(['text/plain', 'Files'], false)).toEqual(files);
  });
});

describe('dropping onto a panel', () => {
  const file = (name: string) => new File(['a'], name, { type: 'image/png' });
  const entry = (name: string) => ({ isFile: true, file: (ok: (f: File) => void) => ok(file(name)) });
  // like the browser: 100 entries at most per call, then an empty list
  const folder = (...inside: object[]) => ({ isFile: false, createReader: () => ({ readEntries: (ok: (e: object[]) => void) => ok(inside.splice(0, 100)) }) });
  const names = async (...items: object[]) => (await droppedFiles({ items } as unknown as DataTransfer)).map((f) => f.name);
  const item = (e: object | null, f: File | null = null) => ({ webkitGetAsEntry: () => e, getAsFile: () => f });

  it('takes files, and everything in folders and their subfolders', async () => {
    expect(await names(item(entry('a.png')), item(folder(entry('b.png'), folder(entry('c.png')), folder())), item(entry('d.png')))).toEqual(['a.png', 'b.png', 'c.png', 'd.png']);
  });

  it('reads large folders to the end', async () => {
    expect(await names(item(folder(...Array.from({ length: 250 }, (_, n) => entry(`${n}.png`)))))).toHaveLength(250);
  });

  it('takes a picture dragged from another page, which has no entry, and leaves text', async () => {
    expect(await names(item(null, file('web.png')), item(null))).toEqual(['web.png']);
  });

  it('collects every item before the browser empties the drop', async () => {
    const items = [item(entry('a.png')), item(entry('b.png'))];
    const got = droppedFiles({ items } as unknown as DataTransfer);
    items.length = 0;
    expect(await got).toHaveLength(2);
  });
});
