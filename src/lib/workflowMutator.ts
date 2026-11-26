/**
 * Pure, functional graph mutation for ComfyUI API prompts.
 *
 * Every exported function takes a graph and returns a NEW graph (inputs are never mutated),
 * so the pipeline is easy to test and replay:
 *
 *   template -> applyCoreParams -> applyProfilePatches -> spliceLoraChain -> validateGraph
 *
 * Wiring rules the studio relies on:
 *   - Model patches (attention, SLG, shift) are inserted directly in front of the sampler's
 *     `model` input, i.e. AFTER whatever already feeds it.
 *   - LoRAs are inserted directly AFTER the loader outputs. Applying patches first and LoRAs
 *     second therefore always yields: Loader -> LoRA 1..N -> patches -> Sampler.
 *   - Disabled / removed LoRAs are never emitted, and `removePassthrough` reconnects
 *     consumers to the upstream link so no orphan references survive.
 */
import { isLink, type ApiNode, type ApiPrompt, type InputValue, type Link, type LoraSlot, type NodeId } from '@/types/comfy';

// ------------------------------------------------------------------ basics

export const clone = (g: ApiPrompt): ApiPrompt => structuredClone(g);

const sameLink = (a: Link, b: Link) => a[0] === b[0] && a[1] === b[1];

/** Smallest free numeric id (as string). Keeps ids readable in ComfyUI error messages. */
export function nextId(g: ApiPrompt): NodeId {
  let max = 0;
  for (const id of Object.keys(g)) {
    const n = Number(id);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return String(max + 1);
}

export function addNode(g: ApiPrompt, node: ApiNode, id?: NodeId): { graph: ApiPrompt; id: NodeId } {
  const out = clone(g);
  const nid = id ?? nextId(out);
  if (out[nid]) throw new Error(`addNode: id ${nid} already exists`);
  out[nid] = structuredClone(node);
  return { graph: out, id: nid };
}

export function setInputs(g: ApiPrompt, id: NodeId, inputs: Record<string, InputValue>): ApiPrompt {
  if (!g[id]) throw new Error(`setInputs: node ${id} not found`);
  const out = clone(g);
  out[id].inputs = { ...out[id].inputs, ...inputs };
  return out;
}

export function findByClass(g: ApiPrompt, ...classTypes: string[]): NodeId[] {
  return Object.keys(g).filter((id) => classTypes.includes(g[id].class_type));
}

export function findByTitle(g: ApiPrompt, title: string): NodeId | undefined {
  return Object.keys(g).find((id) => g[id]._meta?.title === title);
}

/** Every (node, input) that consumes `source`. */
export function consumersOf(g: ApiPrompt, source: Link): { node: NodeId; input: string }[] {
  const res: { node: NodeId; input: string }[] = [];
  for (const [id, node] of Object.entries(g)) {
    for (const [name, v] of Object.entries(node.inputs)) {
      if (isLink(v) && sameLink(v, source)) res.push({ node: id, input: name });
    }
  }
  return res;
}

/** Point every consumer of `from` at `to`, except nodes in `exclude`. */
export function rewire(g: ApiPrompt, from: Link, to: Link, exclude: NodeId[] = []): ApiPrompt {
  const out = clone(g);
  for (const [id, node] of Object.entries(out)) {
    if (exclude.includes(id)) continue;
    for (const [name, v] of Object.entries(node.inputs)) {
      if (isLink(v) && sameLink(v, from)) node.inputs[name] = [to[0], to[1]];
    }
  }
  return out;
}

/**
 * Insert a single-in/single-out patch node after `source`: all current consumers of `source`
 * are moved to the new node's output `outIndex`, and the new node reads `source` on `inputName`.
 */
export function insertAfter(
  g: ApiPrompt,
  source: Link,
  node: Omit<ApiNode, 'inputs'> & { inputs: Record<string, InputValue> },
  inputName: string,
  outIndex = 0,
  id?: NodeId,
): { graph: ApiPrompt; id: NodeId } {
  const { graph, id: nid } = addNode(g, { ...node, inputs: { ...node.inputs, [inputName]: source } }, id);
  return { graph: rewire(graph, source, [nid, outIndex], [nid]), id: nid };
}

/**
 * Insert a patch node on ONE specific edge (consumer.input), leaving other consumers of the
 * same source untouched. Used for "right before the sampler" patches.
 */
export function insertBefore(
  g: ApiPrompt,
  consumer: NodeId,
  consumerInput: string,
  node: ApiNode,
  inputName: string,
  outIndex = 0,
  id?: NodeId,
): { graph: ApiPrompt; id: NodeId } {
  const src = g[consumer]?.inputs[consumerInput];
  if (!isLink(src)) throw new Error(`insertBefore: ${consumer}.${consumerInput} is not a link`);
  const { graph, id: nid } = addNode(g, { ...node, inputs: { ...node.inputs, [inputName]: src } }, id);
  graph[consumer].inputs[consumerInput] = [nid, outIndex];
  return { graph, id: nid };
}

/**
 * Delete a pass-through node and splice its consumers back onto its upstream links.
 * `passthrough` maps output index -> input name (e.g. LoraLoader: {0: 'model', 1: 'clip'}).
 * Outputs without a mapping must have no consumers, or the removal throws (no orphans).
 */
export function removePassthrough(g: ApiPrompt, id: NodeId, passthrough: Record<number, string>): ApiPrompt {
  const node = g[id];
  if (!node) return g;
  const out = clone(g);
  for (const [consumerId, consumer] of Object.entries(out)) {
    for (const [name, v] of Object.entries(consumer.inputs)) {
      if (!isLink(v) || v[0] !== id) continue;
      const upstreamInput = passthrough[v[1]];
      const upstream = upstreamInput ? node.inputs[upstreamInput] : undefined;
      if (!isLink(upstream)) throw new Error(`removePassthrough: ${consumerId}.${name} reads ${id}[${v[1]}] with no upstream`);
      consumer.inputs[name] = [upstream[0], upstream[1]];
    }
  }
  delete out[id];
  return out;
}

/** Remove nodes that nothing consumes and that are not output nodes (cleans dead branches). */
export function pruneUnreachable(g: ApiPrompt, outputClasses: string[]): ApiPrompt {
  const out = clone(g);
  const keep = new Set<NodeId>();
  const visit = (id: NodeId) => {
    if (keep.has(id) || !out[id]) return;
    keep.add(id);
    for (const v of Object.values(out[id].inputs)) if (isLink(v)) visit(v[0]);
  };
  Object.keys(out)
    .filter((id) => outputClasses.includes(out[id].class_type))
    .forEach(visit);
  for (const id of Object.keys(out)) if (!keep.has(id)) delete out[id];
  return out;
}

// --------------------------------------------------------------- anchors

/** Node classes whose MODEL output is a pass-through of their `model` input. */
const MODEL_PASSTHROUGH = new Set([
  'LoraLoader',
  'LoraLoaderModelOnly',
  'ModelSamplingAuraFlow',
  'ModelSamplingSD3',
  'ModelSamplingFlux',
  'ModelSamplingDiscrete',
  'SkipLayerGuidanceDiT',
  'SkipLayerGuidanceDiTSimple',
  'ModelAttentionBackend',
  'CFGNorm',
  'FreeU_V2',
]);

const SAMPLERS = ['KSampler', 'KSamplerAdvanced', 'SamplerCustom', 'CFGGuider', 'BasicGuider'];

export interface Anchors {
  sampler: NodeId;
  /** Output that feeds the first patch/LoRA (loader output). */
  modelSource: Link;
  clipSource?: Link;
  positive?: NodeId;
  negative?: NodeId;
  latent?: NodeId;
}

/** Walk upstream from a link through pass-through nodes until a non-passthrough node is hit. */
function traceToLoader(g: ApiPrompt, link: Link, input: 'model' | 'clip'): Link {
  let cur = link;
  for (let i = 0; i < 64; i++) {
    const n = g[cur[0]];
    if (!n || !MODEL_PASSTHROUGH.has(n.class_type)) return cur;
    const up = n.inputs[input];
    if (!isLink(up)) return cur;
    cur = up;
  }
  throw new Error('traceToLoader: cycle detected');
}

/**
 * Find the sampler, loader outputs and prompt encoders of a template. Works on the studio's
 * own templates and on arbitrary "Save (API)" exports with one sampler.
 */
export function detectAnchors(g: ApiPrompt): Anchors {
  const sampler = findByTitle(g, 'studio:sampler') ?? findByClass(g, ...SAMPLERS)[0];
  if (!sampler) throw new Error('detectAnchors: no sampler node in template');
  const s = g[sampler];
  const modelIn = s.inputs.model;
  if (!isLink(modelIn)) throw new Error('detectAnchors: sampler has no model link');
  const modelSource = traceToLoader(g, modelIn, 'model');

  const pos = s.inputs.positive;
  const neg = s.inputs.negative;
  const positive = isLink(pos) ? pos[0] : undefined;
  const negative = isLink(neg) ? neg[0] : undefined;

  let clipSource: Link | undefined;
  const enc = positive ? g[positive] : undefined;
  if (enc && isLink(enc.inputs.clip)) clipSource = traceToLoader(g, enc.inputs.clip, 'clip');

  const lat = s.inputs.latent_image;
  return { sampler, modelSource, clipSource, positive, negative, latent: isLink(lat) ? lat[0] : undefined };
}

// ----------------------------------------------------------- LoRA chain

export interface LoraChainResult {
  graph: ApiPrompt;
  loraNodeIds: NodeId[];
  modelOut: Link;
  clipOut?: Link;
}

/**
 * Splice an arbitrary LoRA chain after the loader outputs.
 *
 *   Loader.MODEL -> LoRA1 -> LoRA2 -> ... -> LoRAN -> (every previous consumer of Loader.MODEL)
 *   Loader.CLIP  -> LoRA1 -> ...                  -> (every previous consumer of Loader.CLIP)
 *
 * - Disabled slots and slots without a file are skipped entirely (no node is created).
 * - A slot with strengthClip === 0, or a graph without a CLIP source, becomes
 *   LoraLoaderModelOnly so the CLIP path is left untouched (DiT models with LLM encoders).
 * - Node ids are deterministic: `lora_<n>` in chain order.
 */
export function spliceLoraChain(g: ApiPrompt, loras: LoraSlot[], modelSource: Link, clipSource?: Link): LoraChainResult {
  const active = loras.filter((l) => l.enabled && l.name);
  if (active.length === 0) return { graph: g, loraNodeIds: [], modelOut: modelSource, clipOut: clipSource };

  const modelConsumers = consumersOf(g, modelSource);
  const clipConsumers = clipSource ? consumersOf(g, clipSource) : [];
  let out = clone(g);
  let model: Link = modelSource;
  let clip: Link | undefined = clipSource;
  const ids: NodeId[] = [];

  active.forEach((l, i) => {
    const id = `lora_${i + 1}`;
    const useClip = !!clip && l.strengthClip !== 0;
    out[id] = useClip
      ? {
          class_type: 'LoraLoader',
          inputs: { model, clip: clip!, lora_name: l.name, strength_model: round(l.strengthModel), strength_clip: round(l.strengthClip) },
          _meta: { title: `LoRA ${i + 1}` },
        }
      : {
          class_type: 'LoraLoaderModelOnly',
          inputs: { model, lora_name: l.name, strength_model: round(l.strengthModel) },
          _meta: { title: `LoRA ${i + 1}` },
        };
    model = [id, 0];
    if (useClip) clip = [id, 1];
    ids.push(id);
  });

  for (const c of modelConsumers) out[c.node].inputs[c.input] = model;
  if (clip && clipSource && !sameLink(clip, clipSource)) for (const c of clipConsumers) out[c.node].inputs[c.input] = clip;

  return { graph: out, loraNodeIds: ids, modelOut: model, clipOut: clip };
}

/** Remove every LoRA node from a graph (e.g. before re-splicing a new stack). */
export function stripLoras(g: ApiPrompt): ApiPrompt {
  let out = g;
  for (const id of findByClass(g, 'LoraLoader')) out = removePassthrough(out, id, { 0: 'model', 1: 'clip' });
  for (const id of findByClass(out, 'LoraLoaderModelOnly')) out = removePassthrough(out, id, { 0: 'model' });
  return out;
}

const round = (v: number) => Math.round(v * 1000) / 1000;

// ------------------------------------------------------------ validation

export interface GraphIssue {
  node: NodeId;
  input?: string;
  message: string;
}

/**
 * Structural check before submission: every link must point at an existing node and a valid
 * output index (when `outputCounts` is provided from /object_info), and the graph must be acyclic.
 */
export function validateGraph(g: ApiPrompt, outputCounts?: Record<string, number>): GraphIssue[] {
  const issues: GraphIssue[] = [];
  for (const [id, node] of Object.entries(g)) {
    for (const [name, v] of Object.entries(node.inputs)) {
      if (!isLink(v)) continue;
      const src = g[v[0]];
      if (!src) issues.push({ node: id, input: name, message: `links to missing node ${v[0]}` });
      else if (outputCounts && outputCounts[src.class_type] !== undefined && v[1] >= outputCounts[src.class_type])
        issues.push({ node: id, input: name, message: `${src.class_type} has no output ${v[1]}` });
    }
  }
  const state = new Map<NodeId, 1 | 2>();
  const dfs = (id: NodeId): boolean => {
    if (state.get(id) === 2) return false;
    if (state.get(id) === 1) return true;
    state.set(id, 1);
    for (const v of Object.values(g[id]?.inputs ?? {})) if (isLink(v) && g[v[0]] && dfs(v[0])) return true;
    state.set(id, 2);
    return false;
  };
  for (const id of Object.keys(g)) if (dfs(id)) {
    issues.push({ node: id, message: 'cycle detected' });
    break;
  }
  return issues;
}

/** Ordered list of class types along the sampler's model input, loader first. */
export function modelChain(g: ApiPrompt, sampler: NodeId): string[] {
  const chain: string[] = [];
  let cur = g[sampler]?.inputs.model;
  while (isLink(cur)) {
    const n: ApiNode | undefined = g[cur[0]];
    if (!n) break;
    chain.unshift(n.class_type);
    cur = n.inputs.model;
  }
  return chain;
}
