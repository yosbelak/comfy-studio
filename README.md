<div align="center">

<img src="public/icon-192.png" width="88" alt="Comfy Studio icon">

# Comfy Studio

**A calm, prompt-first image studio for ComfyUI.**  
Pick an engine, choose a benchmarked preset, drop references or LoRAs, and press <kbd>Ctrl</kbd>+<kbd>Enter</kbd>. No node graph required.

<p>
  <img src="https://img.shields.io/badge/ComfyUI-Custom_Node-7c6cff?style=flat-square&logo=python&logoColor=white" alt="ComfyUI Custom Node">
  <img src="https://img.shields.io/badge/Engines-Krea_2_%7C_MiniMax_H3-38bdf8?style=flat-square" alt="Krea 2 and MiniMax H3">
  <img src="https://img.shields.io/badge/Upscale-Kandinsky_SR_2.0-10b981?style=flat-square" alt="Kandinsky ImageSR 2.0">
  <img src="https://img.shields.io/badge/React_19-Tauri_2-3178c6?style=flat-square&logo=react&logoColor=white" alt="React 19 + Tauri 2">
  <img src="https://img.shields.io/badge/Tested-RTX_3090_24GB-76b900?style=flat-square&logo=nvidia&logoColor=white" alt="RTX 3090 24GB">
</p>

**ComfyUI Custom Node · Windows Desktop App · Phones & Tablets**

[**Download**](https://github.com/yosbelak/comfy-studio/releases/latest) · [Features](#features) · [Presets (RTX 3090)](#built-in-presets-rtx-3090-24-gb) · [Screenshots](#screenshots) · [Install](#install) · [Shortcuts](#shortcuts) · [Development](#development)

<br>

<img src="docs/screenshots/studio.webp" alt="Comfy Studio: decluttered H3 Image workspace with Kandinsky SR 2.0 editorial render on canvas, preset cards, and filmstrip" width="100%">

<sub>Decluttered <b>H3 Image</b> workspace — <b>Crisp 4 MP · Kandinsky 2x</b> preset on canvas, one-click presets on the left, and live filmstrip on the right.</sub>

</div>

---

## Features

| | Capability | Details |
| :---: | :--- | :--- |
| **1** | **Two Flagship Engines** | **Krea 2** (Turbo & RAW) and **MiniMax H3 Image** at 4 MP, with optional **Krea 2 skin/detail refine** and **Kandinsky ImageSR 2.0** (2× / 4× supersampling). |
| **2** | **H3 Multi-Reference (Zero-LoRA)** | Drop multiple subject photos (`<Picture 1>`, `<Picture 2>`, …) directly into **References** to composite identities with zero LoRA training — plus **Reference Lock · H3 → Kandinsky 2x** for zero face drift. |
| **3** | **Benchmarked One-Click Presets** | Built-in RTX 3090 presets for rapid drafts, everyday keepers, zero-LoRA reference lock, crisp 4 MP supersampling, and 16 MP print-grade masters — plus custom user presets. |
| **4** | **AI Expand & Interrogate** | Expand a few words into a full cinematic Krea 2 or structured H3 Multi-Reference prompt, or interrogate any image with local **Qwen3.5 9B**. |
| **5** | **Canvas, A/B Split & Denoise** | Zoom, pan, Alt-click A/B split compare, live per-step previews + timings, one-click **SeedVR2** upscale, **Denoise** img2img pass for one image or a whole list, and **Send to H3 Ref**. |
| **6** | **LoRA Stack & DSLR EXIF** | Drag-to-reorder LoRA stack with per-slot bypass and strength, plus optional camera EXIF metadata (renders are then saved as JPG instead of PNG). |
| **7** | **Library & Multi-Device** | Full render library with Favorites, Reuse, and bulk delete. Runs as a ComfyUI node (`/studio/`), standalone Windows Tauri desktop app, or installable phone/tablet web app. |

---

## Built-in Presets (RTX 3090 24 GB)

| Engine | Preset | Time (warm) | Output | Best For |
| :--- | :--- | :---: | :---: | :--- |
| **Krea 2** | **Default · Turbo 8** | `~15 s` | `2 MP` | Best speed/realism balance for everyday Krea 2 renders |
| **Krea 2** | **Fast drafts · 4-step LoRA** | `~10 s` | `2 MP` | Rapid prompt & composition iteration |
| **Krea 2** | **RAW · Quality** | `32 st` | Custom | Base non-distilled checkpoints with real negative prompt (CFG 4) |
| **H3 Image** | **Editorial · 4 MP** | `~11 s` | `4 MP` | Fast film look & strong framing for iterating compositions |
| **H3 Image** | **Reference Lock · H3 → Kandinsky 2x** | `~26 s` | `4 MP` | Zero-LoRA multi-reference likeness lock (no Krea 2 repaint drift) |
| **H3 Image** | **Keeper · H3 → Krea 2** | `~31 s` | `4 MP` | Everyday keepers with Krea 2 skin & texture refinement |
| **H3 Image** | **Crisp 4 MP · Kandinsky 2x** | `~55 s` | `4 MP` | **Benchmark winner** — 4→16 MP supersampling (2.47× sharper), downsized to 4 MP |
| **H3 Image** | **Master 16 MP · Kandinsky 2x** | `~55 s` | `16 MP` | Print-grade native 16 MP at creativity 4 (lifelike 1:1 skin pores) |

---

## Screenshots

<table>
  <tr>
    <td width="68%">
      <img src="docs/screenshots/expand.webp" alt="Expand tool turning a short idea into a full structured prompt">
      <p align="center"><sub><b>Expand</b> — turn a short idea into a full Krea 2 or H3 Multi-Reference prompt locally</sub></p>
    </td>
    <td width="32%">
      <img src="docs/screenshots/mobile.webp" alt="Comfy Studio on a phone">
      <p align="center"><sub><b>Phone</b> — responsive &amp; installable to home screen</sub></p>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/library.webp" alt="Library grid of H3 Image and Kandinsky SR 2.0 renders" width="100%"><br>
  <sub><b>Library</b> — every render stored with its prompt, timings, and settings; includes Favorites &amp; bulk selection.</sub>
</p>

---

## Install

Pick one — all three run the exact same studio.

| Target | How to Install |
| :--- | :--- |
| **ComfyUI Custom Node** | Download `ComfyUI-Studio-v<version>.zip` from [Releases](https://github.com/yosbelak/comfy-studio/releases/latest), unzip into `ComfyUI/custom_nodes/`, restart ComfyUI, and open `http://127.0.0.1:8188/studio/` (or **Extensions → Open Comfy Studio**). |
| **Windows Desktop App** | Run `Comfy-Studio_<version>_x64-setup.exe` from [Releases](https://github.com/yosbelak/comfy-studio/releases/latest) (~1.5 MB). Connects to an existing ComfyUI, launches ComfyUI from a folder, or sets up its own private engine. |
| **Phone / Tablet (PWA)** | Open `/studio/` on your device and tap **Add to Home Screen** (see [Home-screen app](#home-screen-app-phones-tablets-pc)). |

Full model, node, hardware, and build requirements are in [REQUIREMENTS.md](REQUIREMENTS.md) and [package/README.md](package/README.md#what-each-feature-needs).

---

## Shortcuts

| Key | Action |
| :--- | :--- |
| <kbd>Ctrl</kbd>+<kbd>Enter</kbd> | Generate |
| <kbd>Esc</kbd> | Cancel (interrupts running job, drops studio's queued jobs) |
| <kbd>Ctrl</kbd>+<kbd>↑</kbd> / <kbd>Ctrl</kbd>+<kbd>↓</kbd> | Weight prompt selection or word: `(word:1.1)` |
| <kbd>←</kbd> / <kbd>→</kbd> | Step through the filmstrip |
| <kbd>Alt</kbd>+Click thumbnail | Pin image as B for A/B split compare |
| Wheel / Drag / Double-click | Zoom / pan / toggle fit &amp; 1:1 on the canvas |

---

## Development

```bash
npm install
npm run dev        # http://localhost:5190 (proxies ComfyUI on :8188)
npm test           # vitest unit tests
npm run build      # tsc -b && vite build
npm run package    # build + release/ComfyUI-Studio/ + release zip
npm run desktop    # Windows Tauri 2 installer
```

**Built with** React 19, Vite, TypeScript, Tailwind CSS v4, Radix UI, Zustand, dnd-kit, and Rust / Tauri 2.

---

<details>
<summary><b>Desktop app, Home-screen PWA, CORS &amp; Graph Architecture</b></summary>

### Desktop app (Windows, Rust/Tauri)
- The Rust side runs a relay on `127.0.0.1:51888` serving the bundled page and forwarding API + `/ws` requests to the chosen ComfyUI instance (same origin, no CORS required).
- Click the connection pill in the top bar to set the ComfyUI address, start ComfyUI from an Easy-Install/portable folder, or provision the built-in private ComfyUI engine.

### Home-screen app (phones, tablets, PC)
`public/manifest.webmanifest` + `icon-192/512.png` make `/studio/` installable. For HTTPS over Tailscale:
```bash
tailscale serve --bg --https=443 http://127.0.0.1:8188   # https://<machine>.<tailnet>.ts.net/studio/
tailscale serve --https=443 off                           # undo
```

### CORS and proxy
- **Default:** Vite proxies `/prompt /queue /history /interrupt /object_info /view /upload /system_stats /free /ws` to `COMFY_TARGET` (`http://127.0.0.1:8188`) and strips the `Origin` header.
- **Direct mode:** Set `VITE_COMFY_URL=http://127.0.0.1:8188` and start ComfyUI with `--enable-cors-header`.

### How the graph is built
```text
Loader ─▶ [distill LoRA] ─▶ LoRA 1 … LoRA N ─▶ Shift ─▶ Attention ─▶ KSampler ─▶ [Krea 2 Refine] ─▶ [Kandinsky SR 2.0]
```
- **Krea 2 Turbo** uses `ConditioningZeroOut` at CFG 1 with optional comfy-kitchen int8 attention (~20% faster on RTX 3090). **RAW** encodes a real negative prompt.
- **H3 Image** uses `CLIPLoader(type minimax)` (Qwen3-VL 32B), H3 image VAE, and `MiniMaxH3ImageConditioning` (with optional `<Picture 1..N>` reference conditioning), followed by optional Krea 2 refine and/or `KandinskyImageSRUpscale` (2× / 4×) + Lanczos downsize.

</details>
