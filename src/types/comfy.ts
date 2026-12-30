// ---------------------------------------------------------------------------
// ComfyUI API typings (checked against ComfyUI 0.43 server.py / execution.py)
// ---------------------------------------------------------------------------

/** Node ids in an API prompt are string keys ("3", "lora_1", ...). */
export type NodeId = string;

/** A connection: [source node id, source output index]. */
export type Link = [NodeId, number];

export type Primitive = string | number | boolean | null;
export type InputValue = Primitive | Link | Primitive[] | Record<string, unknown>;

export interface ApiNode {
  class_type: string;
  inputs: Record<string, InputValue>;
  _meta?: { title?: string };
}

/** API-format prompt ("Save (API)" export): node id -> node. */
export type ApiPrompt = Record<NodeId, ApiNode>;

export function isLink(v: unknown): v is Link {
  return Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'number';
}

// ---------------------------------------------------------------------------
// REST payloads
// ---------------------------------------------------------------------------

export type PreviewMethod = 'default' | 'none' | 'auto' | 'latent2rgb' | 'taesd';

export interface PromptRequest {
  prompt: ApiPrompt;
  client_id: string;
  /** Put the prompt at the front of the queue. */
  front?: boolean;
  extra_data?: {
    /** Per-prompt preview override (execution.py -> set_preview_method). */
    preview_method?: PreviewMethod;
    extra_pnginfo?: Record<string, unknown>;
    [k: string]: unknown;
  };
}

export interface PromptResponse {
  prompt_id: string;
  number: number;
  node_errors: Record<NodeId, NodeError>;
}

export interface NodeErrorDetail {
  type: string;
  message: string;
  details: string;
  extra_info?: Record<string, unknown>;
}

export interface NodeError {
  errors: NodeErrorDetail[];
  dependent_outputs: NodeId[];
  class_type: string;
}

export interface PromptErrorResponse {
  error: { type: string; message: string; details: string; extra_info?: unknown };
  node_errors: Record<NodeId, NodeError>;
}

export interface ImageRef {
  filename: string;
  subfolder: string;
  type: 'output' | 'temp' | 'input';
}

export interface UploadResponse {
  name: string;
  subfolder: string;
  type: 'input' | 'temp' | 'output';
}

/** queue entries: [number, prompt_id, prompt, extra_data, outputs_to_execute, ...] */
export type QueueEntry = [number, string, ApiPrompt, Record<string, unknown>, NodeId[], ...unknown[]];

export interface QueueState {
  queue_running: QueueEntry[];
  queue_pending: QueueEntry[];
}

export interface HistoryEntry {
  prompt: QueueEntry;
  outputs: Record<NodeId, { images?: ImageRef[]; [k: string]: unknown }>;
  status: { status_str: 'success' | 'error'; completed: boolean; messages: [string, Record<string, unknown>][] };
}

export type History = Record<string, HistoryEntry>;

// ---------------------------------------------------------------------------
// /object_info
// ---------------------------------------------------------------------------

/** Legacy combo: [string[], opts]; v3 combo: ["COMBO", {options}]; scalar: ["INT", opts]. */
export type InputSpec = [string | string[], Record<string, unknown>?];

export interface NodeDef {
  input: {
    required?: Record<string, InputSpec>;
    optional?: Record<string, InputSpec>;
    hidden?: Record<string, unknown>;
  };
  input_order?: { required?: string[]; optional?: string[] };
  output: string[];
  output_name: string[];
  name: string;
  display_name: string;
  category: string;
  output_node: boolean;
}

export type ObjectInfo = Record<string, NodeDef>;

// ---------------------------------------------------------------------------
// WebSocket messages (JSON frames)
// ---------------------------------------------------------------------------

export interface WsStatus {
  type: 'status';
  data: { status: { exec_info: { queue_remaining: number } }; sid?: string };
}
export interface WsExecutionStart {
  type: 'execution_start';
  data: { prompt_id: string; timestamp: number };
}
export interface WsExecutionCached {
  type: 'execution_cached';
  data: { prompt_id: string; nodes: NodeId[]; timestamp: number };
}
export interface WsExecuting {
  type: 'executing';
  /** node === null means the prompt finished. */
  data: { prompt_id: string; node: NodeId | null; display_node?: NodeId };
}
export interface WsProgress {
  type: 'progress';
  data: { prompt_id: string; node: NodeId; value: number; max: number };
}
export interface WsProgressState {
  type: 'progress_state';
  data: {
    prompt_id: string;
    nodes: Record<NodeId, { value: number; max: number; state: 'pending' | 'running' | 'finished' | 'error'; node_id: NodeId; display_node_id?: NodeId }>;
  };
}
export interface WsExecuted {
  type: 'executed';
  data: { prompt_id: string; node: NodeId; display_node?: NodeId; output: { images?: ImageRef[]; [k: string]: unknown } };
}
export interface WsExecutionSuccess {
  type: 'execution_success';
  data: { prompt_id: string; timestamp: number };
}
export interface WsExecutionError {
  type: 'execution_error';
  data: {
    prompt_id: string;
    node_id: NodeId;
    node_type: string;
    exception_message: string;
    exception_type: string;
    traceback: string[];
  };
}
export interface WsExecutionInterrupted {
  type: 'execution_interrupted';
  data: { prompt_id: string; node_id: NodeId; node_type: string; executed: NodeId[] };
}

export type WsMessage =
  | WsStatus
  | WsExecutionStart
  | WsExecutionCached
  | WsExecuting
  | WsProgress
  | WsProgressState
  | WsExecuted
  | WsExecutionSuccess
  | WsExecutionError
  | WsExecutionInterrupted;

/** Binary frames: 4-byte big-endian event type, then payload (server.py BinaryEventTypes). */
export enum BinaryEventType {
  PreviewImage = 1,
  UnencodedPreviewImage = 2,
  Text = 3,
  PreviewImageWithMetadata = 4,
}

export interface PreviewFrame {
  blob: Blob;
  promptId?: string;
  nodeId?: NodeId;
}

// ---------------------------------------------------------------------------
// Studio domain types
// ---------------------------------------------------------------------------

export interface LoraSlot {
  id: string;
  name: string;
  /** -2..2, default 1 */
  strengthModel: number;
  /** -2..2. 0 => injected as LoraLoaderModelOnly (DiT LLM encoders take no CLIP LoRA). */
  strengthClip: number;
  enabled: boolean;
}

export type ProfileId = 'krea2' | 'h3';
export type Krea2Variant = 'raw' | 'turbo';
export type SeedMode = 'random' | 'fixed' | 'increment';

export interface Krea2Settings {
  variant: Krea2Variant;
  unet: string;
  textEncoder: string;
  vae: string;
  /** Optional distillation LoRA injected first in Turbo mode (e.g. krea2_turbo_4step). */
  turboLora: string;
  turboLoraStrength: number;
  stylePreset: Krea2Style | null;
}

export type Krea2Style = 'cinematic' | 'editorial' | 'gritty_film' | 'minimal_studio';

/** Krea 2 image-to-image: denoise an input picture (optionally auto-captioned) instead of an empty latent. */
export interface Img2ImgSettings {
  enabled: boolean;
  image: ImageRef | null;
  denoise: number;
  /** caption the image with the Interrogate tab's model and put it before the prompt */
  autoCaption: boolean;
  /** last caption written for `image` (filled in at Generate) */
  caption: string;
}

/** One entry of the Denoise tool's list. */
export interface DenoisePicture {
  image: ImageRef;
  /** the prompt a studio image was made with; '' = have one written from the picture */
  prompt: string;
}

/** Krea 2 img2img pass over a first-stage render (Krea 2 engine's model files; the LoRA stack moves to it). */
export interface RefineSettings {
  refine: boolean;
  refineDenoise: number;
  refineSteps: number;
  /** first-stage image scaled by this before Krea 2 */
  refineScale: number;
}

/** Reference picture wired into MiniMaxH3ImageConditioning as <Picture 1>, <Picture 2>, ... */
export interface H3ReferenceSlot {
  id: string;
  image: ImageRef;
  enabled: boolean;
  /** Optional short label (e.g. "Obama") passed to the H3 Reference prompt expander. */
  label?: string;
}

/** Saved RefMod (.safetensors in models/refmods/) loaded via MiniMaxH3RefModsLoader. */
export interface H3RefModSlot {
  id: string;
  /** Relative name under models/refmods/ without .safetensors (e.g. "Asa"). */
  name: string;
  enabled: boolean;
  /** 0..1, default 1.0 */
  strength: number;
  /** 1..3 (or up to 10), default 1 */
  copies: number;
  /** Optional subject label used by Expand / UI (defaults to display name). */
  label?: string;
  /** Modality kind reported by the library ('video' for multi-photo stacks, 'image' for single frame). */
  kind?: 'image' | 'video' | 'audio' | 'bundle';
}

/** MiniMax H3 Image: diffusion model, Qwen3-VL 32B text encoder (CLIPLoader type minimax), H3 image VAE. */
export interface H3Settings extends RefineSettings {
  unet: string;
  textEncoder: string;
  vae: string;
  /** H3 Video VAE used for creating RefMods and optional Bind-Tags text encoding. */
  videoVae?: string;
  /** Optional multi-reference pictures (<Picture 1>, <Picture 2>, ...) anchored via H3 VAE + Qwen3-VL. */
  references?: H3ReferenceSlot[];
  /** Saved H3 RefMods (.safetensors character/concept packs) applied to H3 Image conditioning. */
  refMods?: H3RefModSlot[];
  /** Master retention multiplier on MiniMaxH3RefModApply (0..1, default 1.0). */
  refModRetention?: number;
  /** When true (and no raw photo refs), present RefMods to Qwen3-VL via MiniMaxH3RefModTextEncode (<Video N> / <Picture N>). */
  refModBindTags?: boolean;
  /** Optional Kandinsky ImageSR 2.0 sharpening/upscale pass after H3 (or after H3 -> Krea 2 refine). */
  kandinskySr?: boolean;
  srModel?: string;
  srVae?: string;
  srScale?: '2x' | '4x';
  srCreativity?: number;
  downsizeEnabled?: boolean;
  downsizeMp?: number;
}

export interface SamplingParams {
  seed: number;
  seedMode: SeedMode;
  steps: number;
  cfg: number;
  shift: number;
  sampler: string;
  scheduler: string;
  width: number;
  height: number;
  batch: number;
  /** comfy-kitchen int8 attention via ModelAttentionBackend (free -20% on the 3090). */
  kitchenAttention: boolean;
}

export interface GenerationRequest {
  profile: ProfileId;
  positive: string;
  negative: string;
  sampling: SamplingParams;
  loras: LoraSlot[];
  krea2: Krea2Settings;
  h3: H3Settings;
  /** set only for a Krea 2 request with image-to-image on and a picture chosen */
  img2img?: Img2ImgSettings;
  /** H3 with Krea 2 refine: the Krea 2 engine's LoRA stack, used on the refine stage */
  refineLoras?: LoraSlot[];
  /** Denoise only: double the size after Krea 2 with these Kandinsky ImageSR files (H3 has its own settings) */
  kandinsky?: { model: string; vae: string };
  filenamePrefix: string;
}

export interface GenerationResult {
  id: string;
  promptId: string;
  images: ImageRef[];
  profile: ProfileId;
  badge: string;
  createdAt: number;
  durationMs: number;
  /** starred in the library */
  favorite?: boolean;
  /** time per step of the run (model loads, encode, sampling, decode...), in run order */
  timings?: { label: string; ms: number }[];
  request: GenerationRequest;
  /** the full graph; older library entries drop it to save browser storage */
  apiPrompt?: ApiPrompt;
}
