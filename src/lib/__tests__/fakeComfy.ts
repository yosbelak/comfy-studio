/** A fake browser and ComfyUI: storage, one WebSocket and the REST routes the studio calls. Import before any studio module. */
import type { ApiPrompt, HistoryEntry, ImageRef } from '@/types/comfy';

export const disk = new Map<string, string>();
/** characters one stored value may hold, like a browser's quota */
export const quota = { max: Infinity };
const storage = {
  getItem: (k: string) => disk.get(k) ?? null,
  setItem: (k: string, v: string) => {
    if (v.length > quota.max) throw new DOMException('full', 'QuotaExceededError');
    disk.set(k, String(v));
  },
  removeItem: (k: string) => void disk.delete(k),
  key: (i: number) => [...disk.keys()][i] ?? null,
  get length() {
    return disk.size;
  },
};

export const server = {
  running: [] as string[],
  pending: [] as string[],
  history: {} as Record<string, Pick<HistoryEntry, 'outputs' | 'status'>>,
  /** graphs sent to /prompt, in order (their ids are run1, run2, ...) */
  queued: [] as { id: string; num: number; prompt: ApiPrompt; extra_data?: Record<string, unknown> }[],
};
let runs = 0;

const row = (id: string) => {
  const entry = server.queued.find((q) => q.id === id);
  return [entry?.num ?? 0, id, entry?.prompt ?? {}, entry?.extra_data ?? {}, []];
};
async function fakeFetch(url: string, init?: { method?: string; body?: string }) {
  const reply = (data: unknown) => ({ ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) });
  if (url === '/prompt') {
    const id = `run${++runs}`;
    const parsed = JSON.parse(init!.body!);
    server.queued.push({ id, num: runs, prompt: parsed.prompt, extra_data: parsed.extra_data });
    server.pending.push(id);
    return reply({ prompt_id: id, number: runs, node_errors: {} });
  }
  if (url === '/queue') {
    if (init?.method === 'POST' && init.body) {
      const body = JSON.parse(init.body) as { delete?: string[]; clear?: boolean };
      if (body.clear) server.pending = [];
      if (body.delete?.length) {
        const drop = new Set(body.delete);
        server.pending = server.pending.filter((id) => !drop.has(id));
      }
      return reply({});
    }
    return reply({ queue_running: server.running.map(row), queue_pending: server.pending.map(row) });
  }
  if (url.startsWith('/history/')) {
    const id = url.slice('/history/'.length);
    return reply(server.history[id] ? { [id]: server.history[id] } : {});
  }
  return { ok: false, status: 503, json: async () => null, text: async () => '' };
}

class FakeSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static last: FakeSocket;
  readyState = 1;
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (e: { data: string }) => void;
  constructor() {
    FakeSocket.last = this;
    setTimeout(() => this.onopen?.());
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
}
/** what ComfyUI sends over the socket */
export const send = (type: string, data: Record<string, unknown>) => FakeSocket.last.onmessage!({ data: JSON.stringify({ type, data }) });
export const dropConnection = () => FakeSocket.last.close();

for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(globalThis, name, { configurable: true, value: storage });
Object.assign(globalThis, { window: { location: { origin: 'http://studio' }, localStorage: storage }, WebSocket: FakeSocket, fetch: fakeFetch });

export const image = (filename: string): ImageRef => ({ filename, subfolder: '', type: 'output' });
/** `id` leaves the queue and lands in ComfyUI's history, as PromptQueue.task_done does */
export function endRun(id: string, end: [string, Record<string, unknown>], images: ImageRef[] = []) {
  server.pending = server.pending.filter((p) => p !== id);
  server.running = server.running.filter((p) => p !== id);
  server.history[id] = {
    outputs: images.length ? { save: { images } } : {},
    status: {
      status_str: end[0] === 'execution_success' ? 'success' : 'error',
      completed: end[0] === 'execution_success',
      messages: [['execution_start', { prompt_id: id, timestamp: 1000 }], [end[0], { prompt_id: id, timestamp: 9000, ...end[1] }]],
    },
  };
}
