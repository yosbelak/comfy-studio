import {
  BinaryEventType,
  type ApiPrompt,
  type History,
  type HistoryEntry,
  type ImageRef,
  type NodeDef,
  type ObjectInfo,
  type PreviewFrame,
  type PromptErrorResponse,
  type PromptRequest,
  type PromptResponse,
  type QueueState,
  type UploadResponse,
  type WsMessage,
} from '@/types/comfy';
import { newId } from '@/lib/browser';

type MessageOf<T extends WsMessage['type']> = Extract<WsMessage, { type: T }>;
type Handler<T extends WsMessage['type']> = (data: MessageOf<T>['data']) => void;

export type ConnectionState = 'connecting' | 'open' | 'reconnecting' | 'closed';

export class ComfyPromptError extends Error {
  readonly response: PromptErrorResponse;
  constructor(response: PromptErrorResponse) {
    const nodeMsgs = Object.entries(response.node_errors ?? {}).flatMap(([id, e]) =>
      e.errors.map((x) => `#${id} ${e.class_type}: ${x.message}${x.details ? ` (${x.details})` : ''}`),
    );
    super([response.error?.message, ...nodeMsgs].filter(Boolean).join('\n'));
    this.name = 'ComfyPromptError';
    this.response = response;
  }
}

function makeClientId(): string {
  const key = 'comfy-studio.clientId';
  try {
    const existing = sessionStorage.getItem(key);
    if (existing) return existing;
    const id = newId();
    sessionStorage.setItem(key, id);
    return id;
  } catch {
    return newId();
  }
}

export interface ComfyClientOptions {
  /** '' = same origin (Vite proxy). Otherwise e.g. http://127.0.0.1:8188 (needs --enable-cors-header). */
  baseUrl?: string;
  clientId?: string;
  maxBackoffMs?: number;
}

/**
 * Thin, dependency-free ComfyUI client:
 *  - one WebSocket per client id with exponential-backoff reconnection
 *  - typed event bus for JSON frames + decoded binary preview frames
 *  - REST helpers for /prompt, /queue, /history, /interrupt, /view, /upload/image, /object_info
 *  - tracks prompts it queued and reconciles them through /history after a reconnect
 */
export class ComfyClient {
  readonly baseUrl: string;
  readonly clientId: string;
  private ws: WebSocket | null = null;
  private state: ConnectionState = 'closed';
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private manualClose = false;
  private readonly maxBackoffMs: number;
  private handlers = new Map<string, Set<(d: any) => void>>();
  private stateListeners = new Set<(s: ConnectionState) => void>();
  private previewListeners = new Set<(p: PreviewFrame) => void>();
  private tracked = new Set<string>();
  private objectInfoCache: ObjectInfo | null = null;

  constructor(opts: ComfyClientOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? '').replace(/\/$/, '');
    this.clientId = opts.clientId ?? makeClientId();
    this.maxBackoffMs = opts.maxBackoffMs ?? 15_000;
  }

  // ----------------------------------------------------------------- socket

  connect(): void {
    this.manualClose = false;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    this.setState(this.attempt === 0 ? 'connecting' : 'reconnecting');

    const httpBase = this.baseUrl || window.location.origin;
    const wsUrl = `${httpBase.replace(/^http/, 'ws')}/ws?clientId=${encodeURIComponent(this.clientId)}`;
    const ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      const wasReconnect = this.attempt > 0;
      this.attempt = 0;
      this.setState('open');
      if (wasReconnect) void this.reconcileTracked();
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') this.handleJson(ev.data);
      else this.handleBinary(ev.data as ArrayBuffer);
    };
    ws.onclose = () => {
      this.ws = null;
      if (this.manualClose) {
        this.setState('closed');
        return;
      }
      this.scheduleReconnect();
    };
    ws.onerror = () => ws.close();
  }

  disconnect(): void {
    this.manualClose = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.ws?.close();
    this.ws = null;
    this.setState('closed');
  }

  get connectionState(): ConnectionState {
    return this.state;
  }

  private scheduleReconnect() {
    this.attempt += 1;
    this.setState('reconnecting');
    const delay = Math.min(this.maxBackoffMs, 500 * 2 ** Math.min(this.attempt, 6)) * (0.75 + Math.random() * 0.5);
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  private setState(s: ConnectionState) {
    if (this.state === s) return;
    this.state = s;
    this.stateListeners.forEach((l) => l(s));
  }

  private handleJson(raw: string) {
    let msg: WsMessage;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    const pid = (msg.data as { prompt_id?: string })?.prompt_id;
    if (pid && (msg.type === 'execution_success' || msg.type === 'execution_error' || msg.type === 'execution_interrupted')) {
      this.tracked.delete(pid);
    }
    this.handlers.get(msg.type)?.forEach((h) => h(msg.data));
    this.handlers.get('*')?.forEach((h) => h(msg));
  }

  private handleBinary(buf: ArrayBuffer) {
    const view = new DataView(buf);
    const event = view.getUint32(0);
    if (event === BinaryEventType.PreviewImage) {
      const fmt = view.getUint32(4);
      const blob = new Blob([buf.slice(8)], { type: fmt === 2 ? 'image/png' : 'image/jpeg' });
      this.previewListeners.forEach((l) => l({ blob }));
    } else if (event === BinaryEventType.PreviewImageWithMetadata) {
      const metaLen = view.getUint32(4);
      const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, metaLen)));
      const blob = new Blob([buf.slice(8 + metaLen)], { type: meta.image_type ?? 'image/jpeg' });
      this.previewListeners.forEach((l) => l({ blob, promptId: meta.prompt_id, nodeId: meta.node_id }));
    }
  }

  /** After a reconnect, emit synthetic completion events for prompts that finished while we were away. */
  private async reconcileTracked() {
    for (const pid of [...this.tracked]) {
      const entry = await this.getHistory(pid).catch(() => null);
      if (!entry?.status?.completed) continue;
      this.tracked.delete(pid);
      for (const [node, output] of Object.entries(entry.outputs)) {
        this.handlers.get('executed')?.forEach((h) => h({ prompt_id: pid, node, output }));
      }
      const type = entry.status.status_str === 'success' ? 'execution_success' : 'execution_error';
      this.handlers.get(type)?.forEach((h) =>
        h({ prompt_id: pid, timestamp: Date.now(), node_id: '', node_type: '', exception_message: 'Finished while disconnected', exception_type: '', traceback: [] }),
      );
    }
  }

  on<T extends WsMessage['type']>(type: T, handler: Handler<T>): () => void {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type)!.add(handler as (d: any) => void);
    return () => this.handlers.get(type)?.delete(handler as (d: any) => void);
  }

  onAny(handler: (msg: WsMessage) => void): () => void {
    if (!this.handlers.has('*')) this.handlers.set('*', new Set());
    this.handlers.get('*')!.add(handler);
    return () => this.handlers.get('*')?.delete(handler);
  }

  onPreview(handler: (p: PreviewFrame) => void): () => void {
    this.previewListeners.add(handler);
    return () => this.previewListeners.delete(handler);
  }

  onConnectionState(handler: (s: ConnectionState) => void): () => void {
    this.stateListeners.add(handler);
    handler(this.state);
    return () => this.stateListeners.delete(handler);
  }

  // ------------------------------------------------------------------- REST

  url(path: string) {
    return `${this.baseUrl}${path}`;
  }

  private async json<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(this.url(path), init);
    if (!res.ok) throw new Error(`${init?.method ?? 'GET'} ${path} -> ${res.status} ${await res.text().catch(() => '')}`);
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  async queuePrompt(prompt: ApiPrompt, opts: Omit<PromptRequest, 'prompt' | 'client_id'> = {}): Promise<PromptResponse> {
    const body: PromptRequest = { prompt, client_id: this.clientId, ...opts };
    const res = await fetch(this.url('/prompt'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.prompt_id) {
      throw new ComfyPromptError(data ?? { error: { type: 'http', message: `HTTP ${res.status}`, details: '' }, node_errors: {} });
    }
    this.tracked.add(data.prompt_id);
    return data as PromptResponse;
  }

  getQueue(): Promise<QueueState> {
    return this.json('/queue');
  }

  async getHistory(promptId: string): Promise<HistoryEntry | null> {
    const h = await this.json<History>(`/history/${encodeURIComponent(promptId)}`);
    return h?.[promptId] ?? null;
  }

  /** Interrupt the running prompt. With promptId, only interrupts if that prompt is the one running. */
  async interrupt(promptId?: string): Promise<void> {
    await this.json('/interrupt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(promptId ? { prompt_id: promptId } : {}),
    });
  }

  /** Remove pending prompts from the queue. */
  async deleteFromQueue(promptIds: string[]): Promise<void> {
    await this.json('/queue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ delete: promptIds }),
    });
    promptIds.forEach((p) => this.tracked.delete(p));
  }

  async clearQueue(): Promise<void> {
    await this.json('/queue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clear: true }) });
  }

  async freeMemory(unloadModels = true): Promise<void> {
    await this.json('/free', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unload_models: unloadModels, free_memory: true }),
    });
  }

  async getObjectInfo(force = false): Promise<ObjectInfo> {
    if (this.objectInfoCache && !force) return this.objectInfoCache;
    this.objectInfoCache = await this.json<ObjectInfo>('/object_info');
    return this.objectInfoCache;
  }

  async getNodeDef(nodeClass: string): Promise<NodeDef | undefined> {
    const r = await this.json<ObjectInfo>(`/object_info/${encodeURIComponent(nodeClass)}`);
    return r?.[nodeClass];
  }

  getSystemStats(): Promise<{ system: Record<string, unknown>; devices: { name: string; vram_total: number; vram_free: number }[] }> {
    return this.json('/system_stats');
  }

  viewUrl(ref: ImageRef, opts: { preview?: 'webp' | 'jpeg'; quality?: number; cacheBust?: boolean } = {}): string {
    const q = new URLSearchParams({ filename: ref.filename, subfolder: ref.subfolder ?? '', type: ref.type ?? 'output' });
    if (opts.preview) q.set('preview', `${opts.preview};${opts.quality ?? 85}`);
    return this.url(`/view?${q}`);
  }

  /** Small cached thumbnail from the ComfyUI-Studio node (/studio/thumb); see Thumb for the /view fallback. */
  thumbUrl(ref: ImageRef, size: number): string {
    const q = new URLSearchParams({ filename: ref.filename, subfolder: ref.subfolder ?? '', type: ref.type ?? 'output', size: String(size) });
    return this.url(`/studio/thumb?${q}`);
  }

  async fetchImageBlob(ref: ImageRef): Promise<Blob> {
    const res = await fetch(this.viewUrl(ref));
    if (!res.ok) throw new Error(`/view ${ref.filename} -> ${res.status}`);
    return res.blob();
  }

  async uploadImage(file: Blob, opts: { filename?: string; subfolder?: string; type?: 'input' | 'temp'; overwrite?: boolean } = {}): Promise<UploadResponse> {
    const form = new FormData();
    form.append('image', file, opts.filename ?? (file instanceof File ? file.name : `studio_${Date.now()}.png`));
    if (opts.subfolder) form.append('subfolder', opts.subfolder);
    form.append('type', opts.type ?? 'input');
    form.append('overwrite', String(opts.overwrite ?? false));
    return this.json('/upload/image', { method: 'POST', body: form });
  }

  async uploadMask(file: Blob, original: ImageRef, opts: { filename?: string } = {}): Promise<UploadResponse> {
    const form = new FormData();
    form.append('image', file, opts.filename ?? `mask_${Date.now()}.png`);
    form.append('original_ref', JSON.stringify(original));
    form.append('type', 'input');
    return this.json('/upload/mask', { method: 'POST', body: form });
  }
}

// --------------------------------------------------------------- utilities

/** Combo options for a node input, for both legacy ([list, opts]) and v3 (["COMBO", {options}]) specs. */
export function comboOptions(info: ObjectInfo | null | undefined, nodeClass: string, input: string): string[] {
  const def = info?.[nodeClass];
  const spec = def?.input.required?.[input] ?? def?.input.optional?.[input];
  if (!spec) return [];
  if (Array.isArray(spec[0])) return spec[0] as string[];
  const opts = (spec[1] as { options?: string[] } | undefined)?.options;
  return Array.isArray(opts) ? opts : [];
}

// same origin everywhere: ComfyUI's /studio/, the Vite proxy, or the desktop app's local relay
export const comfy = new ComfyClient({ baseUrl: import.meta.env.VITE_COMFY_URL || '' });

/** Desktop app only: the ComfyUI address its local relay forwards to (null in a browser). */
export async function desktopServer(): Promise<string | null> {
  try {
    const r = await fetch('/__desktop/server');
    return r.ok ? await r.text() : null;
  } catch {
    return null;
  }
}

async function okOrThrow(r: Response) {
  if (!r.ok) throw new Error(await r.text());
  return r;
}

export async function setDesktopServer(url: string): Promise<void> {
  await okOrThrow(await fetch('/__desktop/server', { method: 'POST', body: url }));
}

/** Desktop app: the ComfyUI it starts from a folder. "external" = something else (EZi, a .bat) is serving it. */
export interface DesktopComfy {
  /** true = the built-in engine (a private ComfyUI the app set up) on `models` */
  engine: boolean;
  models: string;
  folder: string;
  args: string;
  status: 'off' | 'starting' | 'running' | 'external' | 'exited';
  local: boolean;
  log: string | null;
  logPath: string;
  engineInstalled: boolean;
  engineDir: string;
  comfyVersion: string;
  setup: { running: boolean; step: string; error: string | null };
  setupLog: string | null;
}

export type LaunchSettings = Pick<DesktopComfy, 'engine' | 'models' | 'folder' | 'args'>;

export const desktopComfy = async (): Promise<DesktopComfy> => (await okOrThrow(await fetch('/__desktop/comfy'))).json();

const postJson = (path: string, body: unknown) => fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** Saves how the app starts ComfyUI (engine, a folder, or nothing) and starts it if nothing answers yet. */
export async function saveDesktopComfy(settings: LaunchSettings): Promise<void> {
  await okOrThrow(await postJson('/__desktop/comfy', settings));
}

/** Downloads and sets up the built-in engine in the background; progress comes with desktopComfy(). */
export async function installEngine(models: string, args = ''): Promise<void> {
  await okOrThrow(await postJson('/__desktop/engine/install', { engine: true, models, args }));
}

export async function openEngineOutput(): Promise<void> {
  await okOrThrow(await fetch('/__desktop/engine/output', { method: 'POST' }));
}

export const detectComfyFolder = async (folder: string): Promise<{ python: string; launchers: { name: string; args: string }[] }> =>
  (await okOrThrow(await fetch(`/__desktop/comfy/detect?folder=${encodeURIComponent(folder)}`))).json();

/** Windows folder dialog; null when cancelled. */
export async function browseFolder(title: string): Promise<string | null> {
  const r = await okOrThrow(await fetch(`/__desktop/browse?title=${encodeURIComponent(title)}`, { method: 'POST' }));
  return r.status === 204 ? null : r.text();
}
