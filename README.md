<div align="center">

<img src="public/icon-192.png" width="88" alt="Comfy Studio icon">

# Comfy Studio

### A calm, prompt-first creative studio for ComfyUI.

Pick an engine, choose a benchmarked preset, drop character RefMods, reference photos, or LoRAs, and press <kbd>Ctrl</kbd>+<kbd>Enter</kbd>.  
**All the power of ComfyUI — zero node-graph clutter.**

<p>
  <a href="https://github.com/yosbelak/comfy-studio/releases/latest"><img src="https://img.shields.io/badge/Release-v1.9.0-7c6cff?style=flat-square&logo=github&logoColor=white" alt="Latest Release v1.9.0"></a>
  <img src="https://img.shields.io/badge/Engines-Krea_2_%7C_MiniMax_H3-38bdf8?style=flat-square" alt="Krea 2 and MiniMax H3">
  <img src="https://img.shields.io/badge/RefMods-Library_%26_Dataset_Creator-a99af0?style=flat-square" alt="MiniMax H3 RefMods">
  <img src="https://img.shields.io/badge/Upscale-Kandinsky_SR_2.0-10b981?style=flat-square" alt="Kandinsky ImageSR 2.0">
  <img src="https://img.shields.io/badge/Batch-Word_Prompt_Replacer-f59e0b?style=flat-square" alt="Batch Word Prompt Replacer">
  <img src="https://img.shields.io/badge/Stack-React_19_%C2%B7_Tauri_2-3178c6?style=flat-square&logo=react&logoColor=white" alt="React 19 + Tauri 2">
</p>

**ComfyUI Custom Node** (`/studio/`) · **Windows Desktop App** · **Phone & Tablet PWA**

<p>
  <a href="https://github.com/yosbelak/comfy-studio/releases/latest"><b>Download Latest</b></a> &nbsp;·&nbsp;
  <a href="#highlights">Highlights</a> &nbsp;·&nbsp;
  <a href="#visual-tour">Visual Tour</a> &nbsp;·&nbsp;
  <a href="#built-in-presets-rtx-3090-24-gb">Presets</a> &nbsp;·&nbsp;
  <a href="#install">Install</a> &nbsp;·&nbsp;
  <a href="#shortcuts">Shortcuts</a> &nbsp;·&nbsp;
  <a href="#development">Development</a>
</p>

<br>

<img src="docs/screenshots/studio.webp" alt="Comfy Studio workspace: calm H3 Image canvas, collapsed Settings accordions with summary badges, Kandinsky SR 2.0 pipeline, Lock Zoom HUD, and editorial filmstrip" width="100%">

<sub><b>Calm, uncluttered workspace</b> — Settings accordions stay neatly collapsed with live summary pills, distinct engine styling (amber Krea 2 / violet H3), Lock Zoom canvas HUD, and an instant filmstrip.</sub>

</div>

---

> [!TIP]
> **New to ComfyUI on Windows? Start with [ComfyUI-Easy-Install by Tavris1](https://github.com/Tavris1/ComfyUI-Easy-Install)!**  
> We strongly recommend installing ComfyUI with **[Tavris1/ComfyUI-Easy-Install](https://github.com/Tavris1/ComfyUI-Easy-Install)** — a one-click portable Windows setup bundling isolated Python, Git, PyTorch, CUDA, ComfyUI, EZi Desktop, and optional accelerators (SageAttention, FlashAttention, Nunchaku) in one clean folder. Once Easy-Install is running, simply drop **Comfy Studio** into `ComfyUI/custom_nodes/` and open `/studio/`.

---

## Highlights

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Two Flagship Engines + Kandinsky SR 2.0</h3>
      Switch effortlessly between <b>Krea 2</b> (Turbo &amp; RAW) and <b>MiniMax H3 Image</b> at 4 MP, with optional <b>Krea 2 skin/texture refine</b> and <b>Kandinsky ImageSR 2.0</b> (2× / 4× supersampling up to native 16 MP). Built-in conflict guards warn before accidentally running Krea 2 refine or Denoise over an H3 RefMod face.
    </td>
    <td width="50%" valign="top">
      <h3>H3 RefMods Library &amp; Dataset Creator</h3>
      Visual character library with cached face thumbnails, <code>★ Favorites</code>, <b>Recent / Newest</b> sorting, single-select default + stack mode, 1-click custom cover capture from canvas, and automated <b>AI-Toolkit dataset</b> or photo-folder RefMod building (<code>24 photos @ 448px Full Reference</code>).
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Batch Word Prompt Replacer</h3>
      Ordered <code>Find → Replace</code> rule stacks with <b>Whole-word</b> (<code>\b</code>), <b>Case-sensitive</b> (<code>Aa</code>), <b>Regex</b> (<code>.*</code> with <code>$1</code> captures), saved <b>Rule Presets</b>, and bulk paste. Works inline inside <code>.txt</code> Batch Queue, as optional <b>Global Auto-Apply</b>, and directly across <b>live pending ComfyUI queues</b> without touching the running job.
    </td>
    <td width="50%" valign="top">
      <h3>H3 Multi-Reference (Zero-LoRA)</h3>
      Drop multiple subject photos (<code>&lt;Picture 1&gt;</code>, <code>&lt;Picture 2&gt;</code>, …) into <b>References</b> to composite identities without LoRA training — synchronized across Composer, Settings, and Expand, and cleanly hidden whenever Krea 2 is selected.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>AI Expand, Interrogate &amp; Caption-First Denoise</h3>
      Expand short ideas into rich Krea 2, H3 T2I, or H3 Ref prompts with local <b>Qwen3.5 9B</b> or <b>LM Studio</b> (<b>Qwen3.8 27B Heretic</b>, <b>JoyCaption Beta One</b>) plus 1-click <b>Auto-generate</b> and <b>Use &amp; Generate</b>. Batch <b>Denoise</b> reads image captions automatically before rendering.
    </td>
    <td width="50%" valign="top">
      <h3>Precision Canvas, Queue Inspector &amp; Library</h3>
      Smooth pan/zoom with <b>Lock zoom &amp; pan</b> while stepping (<code>←</code>/<code>→</code>), multi-image batch switcher, Alt-click A/B split compare, right-click filmstrip menu, per-job <b>Queue Inspector</b> (<b>Skip current</b> or cancel items), and a searchable <b>Session + Server Disk</b> library.
    </td>
  </tr>
</table>

---

## Visual Tour

<p align="center">
  <img src="docs/screenshots/refmods.webp" alt="RefMods Library displaying character cards, sticky active bar, Favorites filter, sort controls, and active H3 RefMod Composer chip" width="100%"><br>
  <sub><b>RefMods Mode</b> — visual character browser with cached thumbnails, compact sticky Active Bar &amp; Tune drawer, Favorites/Recent/Newest sorting, single-select + stack toggle, and 1-click AI-Toolkit dataset builder.</sub>
</p>

<br>

<p align="center">
  <img src="docs/screenshots/replacer.webp" alt="Batch Word Prompt Replacer modal with ordered rules, presets, Global Auto-Apply toggle, and live red/green word-diff preview" width="100%"><br>
  <sub><b>Batch Word Prompt Replacer</b> — stack Find → Replace rules with word-boundary/regex controls, reusable presets, live word-level diff previews, <code>.txt</code> batch rewriting, and in-place live pending queue updates.</sub>
</p>

<br>

<table>
  <tr>
    <td width="68%" valign="top">
      <img src="docs/screenshots/expand.webp" alt="Expand sidebar turning a short idea into a rich H3 or Krea 2 prompt locally or via LM Studio">
      <p align="center"><sub><b>AI Expand</b> — turn short ideas into engine-tuned Krea 2, H3 T2I, or H3 Ref prompts with local Qwen3.5 or LM Studio and optional <b>Auto-generate</b>.</sub></p>
    </td>
    <td width="32%" valign="top">
      <img src="docs/screenshots/mobile.webp" alt="Comfy Studio responsive 5-tab mobile layout on phone and tablet">
      <p align="center"><sub><b>Phone &amp; Tablet PWA</b> — responsive 5-tab navigation (<code>Create</code>, <code>Settings</code>, <code>RefMods</code>, <code>Tools</code>, <code>Library</code>).</sub></p>
    </td>
  </tr>
</table>

<br>

<p align="center">
  <img src="docs/screenshots/library.webp" alt="Library grid with Session vs Server Disk switcher, prompt search, Favorites, and engine/RefMod character filters" width="100%"><br>
  <sub><b>Searchable Library &amp; Server Disk</b> — filter by prompt text, Favorites, Engine (<code>K2</code> / <code>H3</code> / <code>RefMod</code> / <code>SR</code>), and RefMod character, or browse <b>Server Disk</b> (<code>/studio/outputs</code>) across devices.</sub>
</p>

---

## Built-in Presets (RTX 3090 24 GB)

| Engine | Preset | Time *(warm)* | Output | Best For |
| :--- | :--- | :---: | :---: | :--- |
| **Krea 2** | **Default · Turbo 8** | `~15 s` | `2 MP` | Best speed/realism balance for everyday Krea 2 renders |
| **Krea 2** | **Fast drafts · 4-step LoRA** | `~10 s` | `2 MP` | Rapid prompt & composition iteration |
| **Krea 2** | **RAW · Quality** | `32 st` | Custom | Base non-distilled checkpoints with real negative prompt (CFG 4) |
| **H3 Image** | **Editorial · 4 MP** | `~11 s` | `4 MP` | Fast film look & strong framing while iterating compositions |
| **H3 Image** | **RefMod / Ref Crisp 4 MP · SR 2x** | `~26 s` | `4 MP` | Direct H3 RefMod/reference + Kandinsky 2× SR (zero Krea 2 drift) |
| **H3 Image** | **RefMod Master 16 MP · SR 2x** | `~26 s` | `16 MP` | Direct H3 RefMod + native 16 MP Kandinsky 2× (zero Krea 2 repaint) |
| **H3 Image** | **Keeper · H3 → Krea 2** | `~31 s` | `4 MP` | Everyday keepers with Krea 2 skin & texture refinement |
| **H3 Image** | **Crisp 4 MP · Kandinsky 2x** | `~55 s` | `4 MP` | **Benchmark winner** — 4→16 MP supersampling (2.47× sharper), downsized to 4 MP |
| **H3 Image** | **Master 16 MP · Kandinsky 2x** | `~55 s` | `16 MP` | Print-grade native 16 MP at creativity 4 (lifelike 1:1 skin pores) |

---

## Install

### 1. Recommended Prerequisite (Windows)
If you don't already have ComfyUI set up — or want a clean, portable Windows installation — start with **[ComfyUI-Easy-Install by Tavris1](https://github.com/Tavris1/ComfyUI-Easy-Install)**. It bundles an isolated Python, Git, PyTorch/CUDA, ComfyUI, and optional speedups in a single click and pairs out of the box with Comfy Studio.

### 2. Install Comfy Studio
Choose whichever form fits your workflow — all three run the exact same studio.

| Target | How to Install |
| :--- | :--- |
| **ComfyUI Custom Node** *(Recommended)* | Download `ComfyUI-Studio-v<version>.zip` from [Releases](https://github.com/yosbelak/comfy-studio/releases/latest), extract into `ComfyUI/custom_nodes/` (e.g. `ComfyUI-Easy-Install\ComfyUI\custom_nodes\ComfyUI-Studio`), restart ComfyUI, and open `http://127.0.0.1:8188/studio/` (or **Extensions → Open Comfy Studio**). |
| **Windows Desktop App** | Run `Comfy-Studio_<version>_x64-setup.exe` from [Releases](https://github.com/yosbelak/comfy-studio/releases/latest) (~1.5 MB). Connects to an existing ComfyUI, auto-launches your **ComfyUI-Easy-Install** folder, or provisions its own private engine. |
| **Phone / Tablet (PWA)** | Open `/studio/` on your device and tap **Add to Home Screen** (see [Home-screen PWA](#home-screen-app-phones-tablets-pc) below). |

Full model, custom-node, hardware, and build requirements are documented in [REQUIREMENTS.md](REQUIREMENTS.md) and [package/README.md](package/README.md#what-each-feature-needs).

---

## Shortcuts

| Key | Action |
| :--- | :--- |
| <kbd>Ctrl</kbd>+<kbd>Enter</kbd> | Generate |
| <kbd>Esc</kbd> | Cancel (interrupts running job and clears Studio's pending queue) |
| <kbd>Ctrl</kbd>+<kbd>↑</kbd> / <kbd>Ctrl</kbd>+<kbd>↓</kbd> | Adjust prompt weight on selection or word: `(word:1.1)` |
| <kbd>←</kbd> / <kbd>→</kbd> | Step through filmstrip (auto-syncs Composer prompt; keeps crop when **Lock Zoom** is active) |
| <kbd>Alt</kbd>+Click thumbnail | Pin image as **B** for interactive A/B split compare |
| Right-click filmstrip thumbnail | Quick menu: Compare B, Add as H3 Ref, Denoise, Interrogate, Reuse settings, Favorite |
| Wheel / Drag / Double-click | Zoom / pan / toggle fit &amp; 1:1 on the canvas |

---

## Development

```bash
npm install
npm run dev        # http://localhost:5190 (proxies ComfyUI on :8188)
npm test           # Vitest unit & integration suite
npm run build      # tsc -b && vite build
npm run package    # build + release/ComfyUI-Studio/ + release zip (+ auto-syncs sibling ComfyUI/custom_nodes/ComfyUI-Studio)
npm run desktop    # Windows Tauri 2 installer
```

**Built with** React 19, Vite, TypeScript, Tailwind CSS v4, Radix UI, Zustand, dnd-kit, and Rust / Tauri 2.

---

<details>
<summary><b>Desktop App, Home-Screen PWA, CORS &amp; Graph Architecture</b></summary>

### Desktop app (Windows, Rust/Tauri)
- Runs a local relay on `127.0.0.1:51888` serving the bundled studio and forwarding REST + `/ws` traffic to your ComfyUI server (same origin, zero CORS setup).
- Click the connection pill in the top bar to switch ComfyUI addresses, point at your **[ComfyUI-Easy-Install](https://github.com/Tavris1/ComfyUI-Easy-Install)** folder, or manage the built-in private ComfyUI engine.

### Home-screen app (phones, tablets, PC)
`public/manifest.webmanifest` + `icon-192/512.png` make `/studio/` installable as a fullscreen PWA. For HTTPS over Tailscale:
```bash
tailscale serve --bg --https=443 http://127.0.0.1:8188   # https://<machine>.<tailnet>.ts.net/studio/
tailscale serve --https=443 off                           # undo
```

### CORS and proxy
- **Default:** Vite proxies `/prompt /queue /history /interrupt /object_info /view /upload /system_stats /free /ws /studio/* /refmods` to `COMFY_TARGET` (`http://127.0.0.1:8188`) and strips the `Origin` header.
- **Direct mode:** Set `VITE_COMFY_URL=http://127.0.0.1:8188` and start ComfyUI with `--enable-cors-header`.

### How the graph is built
```text
Loader ─▶ [distill LoRA] ─▶ LoRA 1 … LoRA N ─▶ Shift ─▶ Attention ─▶ [H3 RefMods] ─▶ KSampler ─▶ [Krea 2 Refine] ─▶ [Kandinsky SR 2.0]
```
- **Krea 2 Turbo** uses `ConditioningZeroOut` at CFG 1 with optional comfy-kitchen int8 attention (~20% faster on RTX 3090). **RAW** encodes a real negative prompt.
- **H3 Image** uses `CLIPLoader(type minimax)` (Qwen3-VL 32B), H3 image VAE, and `MiniMaxH3ImageConditioning` (with optional `<Picture 1..N>` references and Visual-only `MiniMaxH3RefModsLoader` → `MiniMaxH3RefModApply` or tag-bound `MiniMaxH3RefModTextEncode`), followed by optional Krea 2 refine and/or `KandinskyImageSRUpscale` (2× / 4×) + Lanczos downsize.

</details>
