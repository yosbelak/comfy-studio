<div align="center">

<img src="public/icon-192.png" width="88" alt="Comfy Studio icon">

# Comfy Studio

**A calm, prompt-first image studio for ComfyUI.**  
Pick an engine, choose a benchmarked preset, drop references, RefMods, or LoRAs, and press <kbd>Ctrl</kbd>+<kbd>Enter</kbd>. No node graph required.

<p>
  <img src="https://img.shields.io/badge/ComfyUI-Custom_Node-7c6cff?style=flat-square&logo=python&logoColor=white" alt="ComfyUI Custom Node">
  <img src="https://img.shields.io/badge/Engines-Krea_2_%7C_MiniMax_H3-38bdf8?style=flat-square" alt="Krea 2 and MiniMax H3">
  <img src="https://img.shields.io/badge/RefMods-Visual_Library_%26_Creator-a99af0?style=flat-square" alt="MiniMax H3 RefMods">
  <img src="https://img.shields.io/badge/Upscale-Kandinsky_SR_2.0-10b981?style=flat-square" alt="Kandinsky ImageSR 2.0">
  <img src="https://img.shields.io/badge/React_19-Tauri_2-3178c6?style=flat-square&logo=react&logoColor=white" alt="React 19 + Tauri 2">
  <img src="https://img.shields.io/badge/Tested-RTX_3090_24GB-76b900?style=flat-square&logo=nvidia&logoColor=white" alt="RTX 3090 24GB">
</p>

**ComfyUI Custom Node · Windows Desktop App · Phones & Tablets**

[**Download**](https://github.com/yosbelak/comfy-studio/releases/latest) · [Features](#features) · [Presets (RTX 3090)](#built-in-presets-rtx-3090-24-gb) · [Screenshots](#screenshots) · [Install](#install) · [Shortcuts](#shortcuts) · [Development](#development)

<br>

<img src="docs/screenshots/studio.webp" alt="Comfy Studio v1.8: calm H3 Image workspace with collapsed Settings accordions, Kandinsky SR 2.0 render on canvas, Lock Zoom HUD, and filmstrip" width="100%">

<sub>Decluttered <b>H3 Image</b> workspace — all Settings sections neatly collapsed by default with live summary badges, color-coded engine pills (amber Krea 2 / violet H3), Lock Zoom HUD, and live filmstrip.</sub>

</div>

---

> [!TIP]
> **New to ComfyUI on Windows? Start with [ComfyUI-Easy-Install by Tavris1](https://github.com/Tavris1/ComfyUI-Easy-Install)!**  
> We strongly recommend installing ComfyUI with **[Tavris1/ComfyUI-Easy-Install](https://github.com/Tavris1/ComfyUI-Easy-Install)** — a one-click portable Windows setup that bundles Python, Git, PyTorch, CUDA, ComfyUI, EZi Desktop, and optional performance accelerators (SageAttention, FlashAttention, Nunchaku) into one clean folder. Once Easy-Install is up, simply unzip **Comfy Studio** into `ComfyUI/custom_nodes/` and open `/studio/`.

---

## Features

| | Capability | Details |
| :---: | :--- | :--- |
| **1** | **Two Flagship Engines** | **Krea 2** (Turbo & RAW) and **MiniMax H3 Image** at 4 MP with distinct visual identities, optional **Krea 2 skin/detail refine**, and **Kandinsky ImageSR 2.0** (2× / 4× supersampling). |
| **2** | **H3 RefMods Library & Dataset Creator** | Browse saved character RefMods with face thumbnails, `★ Favorites`, `Recent` / `Newest` sorting, single-select default + stack mode, custom cover capture from canvas, and 1-click **AI-Toolkit dataset** or photo-folder RefMod creation (`24 photos @ 448px Full Reference`). |
| **3** | **H3 Multi-Reference (Zero-LoRA)** | Drop multiple subject photos (`<Picture 1>`, `<Picture 2>`, …) directly into **References** to composite identities with zero LoRA training — synchronized across Composer, Settings, and Expand, and cleanly hidden when Krea 2 is selected. |
| **4** | **Smart Conflict Guard & Presets** | Built-in RTX 3090 presets (including **RefMod / Ref Crisp 4 MP** and **RefMod Master 16 MP** with Kandinsky SR 2x) plus automatic reminders so you don't accidentally run Krea 2 refine/Denoise over an H3 RefMod face. |
| **5** | **AI Expand, Interrogate & Denoise** | Local **Qwen3.5 9B** or **LM Studio** (**Qwen3.8 27B Heretic**, **JoyCaption Beta One**) for prompt expansion & visual captioning with **Auto-generate** and **Use & Generate**. Streamlined **Denoise** always reads image captions first. |
| **6** | **Canvas, Lock Zoom, Batch & Queue** | Smooth pan/zoom, **Lock zoom & pan** while stepping (`←`/`→`) to inspect faces across variations, multi-image **batch switcher**, Alt-click A/B split compare, right-click **Filmstrip context menu**, **Batch Word Prompt Replacer** (ordered rules, presets, `.txt` Batch Queue live diff, Global Auto-Apply, and live pending queue rewriting), and a per-job **Queue Inspector** (**Skip current** or cancel individual items). |
| **7** | **Searchable Library & Server Disk Browser** | Filter Session history by prompt search, Favorites, Engine (`K2`/`H3`/`RefMod`/`SR`), and RefMod character — or switch to **Server Disk** (`/studio/outputs`) to browse renders across PCs and tablets beyond browser storage limits. |
| **8** | **LoRA Stack, DSLR EXIF & Multi-Device** | Drag-to-reorder LoRA stack, optional single-JPG camera EXIF metadata, and responsive 5-tab mobile/tablet PWA layout. Runs as a ComfyUI custom node (`/studio/`) or Windows Tauri desktop app. |

---

## Built-in Presets (RTX 3090 24 GB)

| Engine | Preset | Time (warm) | Output | Best For |
| :--- | :--- | :---: | :---: | :--- |
| **Krea 2** | **Default · Turbo 8** | `~15 s` | `2 MP` | Best speed/realism balance for everyday Krea 2 renders |
| **Krea 2** | **Fast drafts · 4-step LoRA** | `~10 s` | `2 MP` | Rapid prompt & composition iteration |
| **Krea 2** | **RAW · Quality** | `32 st` | Custom | Base non-distilled checkpoints with real negative prompt (CFG 4) |
| **H3 Image** | **Editorial · 4 MP** | `~11 s` | `4 MP` | Fast film look & strong framing for iterating compositions |
| **H3 Image** | **RefMod / Ref Crisp 4 MP · SR 2x** | `~26 s` | `4 MP` | Direct H3 RefMod/reference + Kandinsky 2x SR (no Krea 2 drift) |
| **H3 Image** | **RefMod Master 16 MP · SR 2x** | `~26 s` | `16 MP` | Direct H3 RefMod + native 16 MP Kandinsky 2x (zero Krea 2 repaint) |
| **H3 Image** | **Keeper · H3 → Krea 2** | `~31 s` | `4 MP` | Everyday keepers with Krea 2 skin & texture refinement |
| **H3 Image** | **Crisp 4 MP · Kandinsky 2x** | `~55 s` | `4 MP` | **Benchmark winner** — 4→16 MP supersampling (2.47× sharper), downsized to 4 MP |
| **H3 Image** | **Master 16 MP · Kandinsky 2x** | `~55 s` | `16 MP` | Print-grade native 16 MP at creativity 4 (lifelike 1:1 skin pores) |

---

## Screenshots

<p align="center">
  <img src="docs/screenshots/refmods.webp" alt="RefMods Library with character thumbnails, sticky active bar, favorites, sort controls, and H3 Composer chip" width="100%"><br>
  <sub><b>RefMods Mode</b> — visual character library with cached face thumbnails, compact sticky Active Bar + Tune drawer, Favorites/Recent/Newest sorting, and 1-click AI-Toolkit dataset creation.</sub>
</p>

<table>
  <tr>
    <td width="68%">
      <img src="docs/screenshots/expand.webp" alt="Expand tool turning a short idea into a full H3 or Krea 2 prompt with Auto-generate">
      <p align="center"><sub><b>Expand</b> — turn a short idea into a full Krea 2, H3 T2I, or H3 Ref prompt locally or via LM Studio, with 1-click <b>Use &amp; Generate</b></sub></p>
    </td>
    <td width="32%">
      <img src="docs/screenshots/mobile.webp" alt="Comfy Studio responsive 5-tab mobile layout">
      <p align="center"><sub><b>Phone / Tablet</b> — responsive 5-tab layout &amp; installable PWA</sub></p>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/library.webp" alt="Library grid with Session vs Server Disk switcher, prompt search, and engine/RefMod filter pills" width="100%"><br>
  <sub><b>Library</b> — instant prompt search, Engine/RefMod filters, Favorites, bulk Denoise, and cross-device <b>Server Disk</b> browsing.</sub>
</p>

---

## Install

### Recommended Prerequisite (Windows)
If you don't have ComfyUI set up yet (or want a clean, self-contained Windows install), get **[ComfyUI-Easy-Install by Tavris1](https://github.com/Tavris1/ComfyUI-Easy-Install)** first. It installs an isolated portable Python, Git, PyTorch/CUDA, ComfyUI, and optional speedups in one click — and pairs seamlessly with Comfy Studio.

### Install Comfy Studio
Pick one — all three run the exact same studio.

| Target | How to Install |
| :--- | :--- |
| **ComfyUI Custom Node** *(Recommended)* | Download `ComfyUI-Studio-v<version>.zip` from [Releases](https://github.com/yosbelak/comfy-studio/releases/latest), unzip into `ComfyUI/custom_nodes/` (e.g. `ComfyUI-Easy-Install\ComfyUI\custom_nodes\ComfyUI-Studio`), restart ComfyUI, and open `http://127.0.0.1:8188/studio/` (or **Extensions → Open Comfy Studio**). |
| **Windows Desktop App** | Run `Comfy-Studio_<version>_x64-setup.exe` from [Releases](https://github.com/yosbelak/comfy-studio/releases/latest) (~1.5 MB). Connects to an existing ComfyUI, launches your **ComfyUI-Easy-Install** folder automatically, or sets up its own private engine. |
| **Phone / Tablet (PWA)** | Open `/studio/` on your device and tap **Add to Home Screen** (see [Home-screen app](#home-screen-app-phones-tablets-pc)). |

Full model, node, hardware, and build requirements are in [REQUIREMENTS.md](REQUIREMENTS.md) and [package/README.md](package/README.md#what-each-feature-needs).

---

## Shortcuts

| Key | Action |
| :--- | :--- |
| <kbd>Ctrl</kbd>+<kbd>Enter</kbd> | Generate |
| <kbd>Esc</kbd> | Cancel (interrupts running job, drops studio's queued jobs) |
| <kbd>Ctrl</kbd>+<kbd>↑</kbd> / <kbd>Ctrl</kbd>+<kbd>↓</kbd> | Weight prompt selection or word: `(word:1.1)` |
| <kbd>←</kbd> / <kbd>→</kbd> | Step through the filmstrip (automatically syncs Composer prompt; preserves crop if Lock Zoom is on) |
| <kbd>Alt</kbd>+Click thumbnail | Pin image as B for A/B split compare |
| Right-click filmstrip thumbnail | Quick actions: Compare B, Add as H3 Ref, Denoise, Interrogate, Reuse settings, Favorite |
| Wheel / Drag / Double-click | Zoom / pan / toggle fit &amp; 1:1 on the canvas |

---

## Development

```bash
npm install
npm run dev        # http://localhost:5190 (proxies ComfyUI on :8188)
npm test           # vitest unit tests
npm run build      # tsc -b && vite build
npm run package    # build + release/ComfyUI-Studio/ + release zip (+ auto-syncs sibling ComfyUI/custom_nodes/ComfyUI-Studio)
npm run desktop    # Windows Tauri 2 installer
```

**Built with** React 19, Vite, TypeScript, Tailwind CSS v4, Radix UI, Zustand, dnd-kit, and Rust / Tauri 2.

---

<details>
<summary><b>Desktop app, Home-screen PWA, CORS &amp; Graph Architecture</b></summary>

### Desktop app (Windows, Rust/Tauri)
- The Rust side runs a relay on `127.0.0.1:51888` serving the bundled page and forwarding API + `/ws` requests to the chosen ComfyUI instance (same origin, no CORS required).
- Click the connection pill in the top bar to set the ComfyUI address, point it at your **[ComfyUI-Easy-Install](https://github.com/Tavris1/ComfyUI-Easy-Install)** folder, or provision the built-in private ComfyUI engine.

### Home-screen app (phones, tablets, PC)
`public/manifest.webmanifest` + `icon-192/512.png` make `/studio/` installable. For HTTPS over Tailscale:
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
